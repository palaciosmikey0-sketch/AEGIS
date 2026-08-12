import OpenAI from "openai";

const apiKey = process.env.OPENAI_API_KEY;

if (!apiKey) {
  throw new Error("OPENAI_API_KEY no está configurada en los Secrets de Replit.");
}

export const openai = new OpenAI({
  apiKey,
});