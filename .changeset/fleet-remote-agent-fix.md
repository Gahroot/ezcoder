---
"@prestyj/cli": patch
---

Fleet: agents and Goal workers start on updated machines again (they now send the fleet protocol headers, and reach TLS-pinned nodes). Before starting, an agent checks that the machine is signed in to its model provider and says how to fix it if not. `fleet nodes` lists each machine's logins. `ezcoder fleet|node|goals|validate|cloud --help` shows that command's own usage. The auto-detected validation test stage builds a workspace before testing it.
