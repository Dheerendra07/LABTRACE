export interface GenerateRequest {
  system: string;
  prompt: string;
  temperature?: number;
  maxOutputTokens?: number;
}

export interface GenerateResponse {
  text: string;
  provider: string;
  model: string;
}

export interface LlmProvider {
  generate(request: GenerateRequest): Promise<GenerateResponse>;
}
