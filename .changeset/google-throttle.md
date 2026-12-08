---
"@prestyj/ai": patch
---

Fix Claude and Gemini over the Google sign-in reporting "usage limit reached" when Google is only throttling shared capacity. These throttles are now retried for a few seconds and, if they persist, say so plainly instead of blaming your quota. Also fix replies that failed when Google sent two JSON lines in one stream event.
