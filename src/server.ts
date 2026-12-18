import http, { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import OpenAI from "openai";
import "dotenv/config";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, "..", "public");

const PORT = Number(process.env.PORT) || 3000;
const DEFAULT_MODEL = "gpt-6-luna";

const ALLOWED_MODELS = new Set([
    "gpt-6-luna",
    "gpt-6-sol",
    "gpt-6.3-astra",
    "gpt-5.6-luna"
]);

const MIME_TYPES: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml"
};

interface ChatRequestBody {
    message?: unknown;
    previousResponseId?: unknown;
    model?: unknown;
    instructions?: unknown;
}

function getClient(): OpenAI {
    const apiKey = process.env.OPENAI_API_KEY?.trim();
    if (!apiKey) {
        throw new Error("Missing OPENAI_API_KEY in .env");
    }
    return new OpenAI({ apiKey });
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
    res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(payload));
}

function sendSseEvent(res: ServerResponse, event: string, data: unknown): void {
    if (res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

async function readJsonBody<T>(req: IncomingMessage, maxBytes = 1024 * 1024): Promise<T> {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buffer.length;
        if (totalBytes > maxBytes) {
            throw new Error("Request body too large");
        }
        chunks.push(buffer);
    }

    const raw = Buffer.concat(chunks).toString("utf-8").trim();
    if (!raw) return {} as T;
    return JSON.parse(raw) as T;
}

async function serveStaticFile(reqPath: string, res: ServerResponse): Promise<void> {
    const relativePath = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
    const resolvedPath = path.resolve(PUBLIC_DIR, relativePath);

    // Prevent directory traversal outside public/
    if (resolvedPath !== PUBLIC_DIR && !resolvedPath.startsWith(PUBLIC_DIR + path.sep)) {
        sendJson(res, 403, { error: "Forbidden" });
        return;
    }

    try {
        const content = await fs.readFile(resolvedPath);
        const ext = path.extname(resolvedPath).toLowerCase();
        res.writeHead(200, { "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream" });
        res.end(content);
    } catch {
        sendJson(res, 404, { error: "Not found" });
    }
}

async function handleChat(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body: ChatRequestBody;
    try {
        body = await readJsonBody<ChatRequestBody>(req);
    } catch (err) {
        const message = err instanceof Error ? err.message : "Invalid JSON body";
        sendJson(res, 400, { error: message });
        return;
    }

    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message) {
        sendJson(res, 400, { error: "Message is required." });
        return;
    }

    const requestedModel = typeof body.model === "string" ? body.model.trim() : "";
    const model = ALLOWED_MODELS.has(requestedModel) ? requestedModel : DEFAULT_MODEL;

    const previousResponseId =
        typeof body.previousResponseId === "string" && body.previousResponseId.trim()
            ? body.previousResponseId.trim()
            : undefined;

    const instructions =
        typeof body.instructions === "string" && body.instructions.trim()
            ? body.instructions.trim()
            : undefined;

    let client: OpenAI;
    try {
        client = getClient();
    } catch (err) {
        const errMsg = err instanceof Error ? err.message : "OpenAI configuration error";
        sendJson(res, 500, { error: errMsg });
        return;
    }

    res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive"
    });

    const abortController = new AbortController();
    res.on("close", () => {
        if (!res.writableEnded) {
            abortController.abort();
        }
    });

    try {
        const stream = await client.responses.create(
            {
                model,
                input: message,
                ...(previousResponseId ? { previous_response_id: previousResponseId } : {}),
                ...(instructions ? { instructions } : {}),
                stream: true
            },
            { signal: abortController.signal }
        );

        let completedResponseId: string | undefined;

        for await (const event of stream) {
            if (event.type === "response.output_text.delta") {
                sendSseEvent(res, "delta", { delta: event.delta });
            } else if (event.type === "response.completed") {
                completedResponseId = event.response.id;
                sendSseEvent(res, "done", {
                    responseId: event.response.id,
                    model: event.response.model,
                    usage: event.response.usage ?? null
                });
            } else if (event.type === "error") {
                sendSseEvent(res, "error", { message: event.message });
            } else if (event.type === "response.failed") {
                const failureMessage = event.response.error?.message ?? "Response failed.";
                sendSseEvent(res, "error", { message: failureMessage });
            }
        }

        if (!completedResponseId && !res.writableEnded) {
            sendSseEvent(res, "done", { responseId: null, model });
        }
    } catch (err) {
        if (abortController.signal.aborted) {
            return;
        }
        const errMessage = err instanceof Error ? err.message : "Failed to generate response.";
        sendSseEvent(res, "error", { message: errMessage });
    } finally {
        if (!res.writableEnded) {
            res.end();
        }
    }
}

const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

    if (req.method === "GET" && reqUrl.pathname === "/api/health") {
        sendJson(res, 200, {
            ok: true,
            defaultModel: DEFAULT_MODEL,
            hasApiKey: Boolean(process.env.OPENAI_API_KEY?.trim())
        });
        return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/api/chat") {
        await handleChat(req, res);
        return;
    }

    if (req.method === "GET") {
        await serveStaticFile(reqUrl.pathname, res);
        return;
    }

    sendJson(res, 405, { error: "Method not allowed" });
});

server.listen(PORT, () => {
    console.log(`AI Web App running at http://localhost:${PORT}`);
});
