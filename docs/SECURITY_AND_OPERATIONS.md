# Security and operations

The vault is a self-hosted application, not a security-certified service. Run current dependency audits for the root, `webapp`, and `server` packages before deployment. Keep Node and MongoDB patched and use HTTPS, a strong unique JWT secret, restricted MongoDB access, backups, and a trusted reverse proxy configuration.

The browser stores the vault session token, and parts of the application use tokens in URLs for media and extension-to-Studio handoff. URLs may be exposed to browser history, logs, or intermediaries; review these flows before public deployment. Avoid sharing screenshots or links containing tokens. Restrict server logs and apply an appropriate referrer policy.

Optional reminder email currently stores an SMTP app password in the database. Restrict database access and backups; do not use a primary email password. This mechanism needs credential encryption and an operational key-management design before public multi-user deployment. The scheduler also uses the server's time zone, which may differ from each user's chosen local day.

Study links are private vault data but the destination provider's sharing rules still apply. AI requests can send caption excerpts to the configured provider. Screenshots and notes sync when configured and signed in; the transcript index stays local to the extension device.

Do not publish `.env`, keys, tester data, local database files, or logs. The ignore rules cover the standard local paths but always review staged files and repository history. Run browser-based checks and a security review before release; passing automated tests does not prove the absence of vulnerabilities.
