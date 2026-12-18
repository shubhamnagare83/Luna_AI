import OpenAI from "openai";
import "dotenv/config";

const client = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY
});

async function main() {
    const response = await client.responses.create({
        model: "gpt-6-luna",
        input: "give me raodmap for ai developer."
    });

    console.log(response.output_text);
}

main();
