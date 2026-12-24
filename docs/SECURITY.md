# Security

## In place

- **Separation:** the workspace comes from the session. Every query filters by it, and integration tests try to read, change, link and search another person's records.
- **Passwords:** scrypt with a random salt, at least 12 characters, guessable ones refused. Eight wrong attempts lock an account for 10 minutes. Unknown emails take as long to reject as wrong passwords.
- **Recovery:** a 100-bit code, stored only as a hash, that works once and signs out every device.
- **Sessions:** random tokens stored as hashes, HttpOnly and SameSite=Strict cookies, seven-day expiry, a device list with remote sign-out.
- **Requests:** CSRF token and same-origin check on every change, a strict Content Security Policy with no inline scripts or styles, and all user text inserted as text, never HTML.
- **Limits:** per person for questions, uploads and everyday use, per network for sign-up and failed sign-ins. Counted in the database, so a restart doesn't reset them.
- **Deleting:** an owner can erase a workspace, or hand it to someone else. Both need the password.
- **Restoring:** a backup is treated as untrusted input. It can only create a new workspace owned by the person restoring it, and originals can only be PDFs or plain text.
- **On the device:** only the app's own files are stored for offline use, never research.
- **Evidence:** provider results are only accepted as ids that exist in the same workspace.
- **Paper lookups:** only a paper's DOI is sent to Crossref or DataCite, with no workspace, account or contact details. The addresses are fixed in code, so a DOI can't direct a request elsewhere. `LABTRACE_PAPER_CHECKS=false` turns lookups off.
- **Drafts:** unsent text is kept in that browser only, per account and workspace, and cleared on saving or signing out.
- **Logs:** request ids, routes and timings. No bodies, questions, cookies or source text.

## Know before opening it to the public

1. **Email addresses are not verified.** Someone can register an address they don't own. Verification needs an email provider.
2. There is no multi-factor sign-in.
3. Uploaded PDFs are not scanned for malware. Only members of the same workspace can open them.
4. Files are not separately encrypted; they rely on the database provider's disk encryption.
5. With Moss enabled, questions and source passages are sent to that provider.
6. No independent security review has been done. Don't store regulated or patient data.
