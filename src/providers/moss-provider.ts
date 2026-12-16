import type { GenerateRequest, GenerateResponse, LlmProvider } from "./llm-provider";

/**
 * Moss adapter placeholder.
 * Intentionally fails closed until the official endpoint and wire contract are verified.
 */
export class MossProvider implements LlmProvider {
  async generate(_request: GenerateRequest): Promise<GenerateResponse> {
    throw new Error(
      "Moss provider is not configured: verify the official API contract before enabling live inference."
    );
  }
}
