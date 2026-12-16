# Moss inference integration

The provider adapter is intentionally not wired to a guessed endpoint or SDK.

Before implementation, verify from the official Moss dashboard or documentation:
- API base URL and version
- Authentication header / token format
- Supported model identifiers
- Request schema and streaming behavior
- Response schema, errors, rate limits and timeout guidance
- Data retention / privacy behavior and usage costs

Implementation contract:
- Keep provider-specific transport inside `src/providers/moss`.
- Expose a small typed interface to application services.
- Add request timeout, bounded retries for transient failures, and structured error mapping.
- Never log authorization headers, prompts containing private research, or raw provider responses by default.
- Add contract tests using sanitized fixtures before enabling live requests.

Do not paste API keys into chat or commit them. Configure secrets in the deployment environment.
