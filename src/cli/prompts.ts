import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

export async function askText(question: string, fallback = ""): Promise<string> {
  const rl = createInterface({ input, output });
  try {
    const suffix = fallback ? ` (${fallback})` : "";
    const answer = await rl.question(`${question}${suffix}: `);
    return answer.trim() || fallback;
  } finally {
    rl.close();
  }
}
