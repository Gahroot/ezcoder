---
"@prestyj/cli": patch
---

Fleet commands (`fleet`, `node`, `goals`, `validate`, `cloud`) now show a machine's real error instead of rewriting it as a model-provider error (a failed `fleet update` used to read "provider server error (500)"). When a node can't update itself because npm's global folder needs root, it says so and gives the exact fix.
