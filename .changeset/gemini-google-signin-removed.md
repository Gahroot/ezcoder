---
"@prestyj/ai": minor
"@prestyj/core": minor
"@prestyj/engine": minor
"@prestyj/cli": minor
---

Breaking: the "Sign in with Google (Antigravity)" option for Gemini is removed, along with the `Claude Opus 5.5 (Google)` and `Claude Sonnet 5.5 (Google)` models that depended on it. Google's Antigravity terms don't allow using that sign-in outside Google's own `agy` client, so EZ Coder no longer calls Google's Code Assist or Antigravity endpoints. Gemini in EZ Coder now uses only a Google AI Studio API key. If you have a Google AI plan, use it through the `agy` (Antigravity CLI) session instead. An old Google sign-in saved in `auth.json` is ignored and cleared the next time you log out of Gemini.
