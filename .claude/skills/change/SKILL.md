---
name: change
description: Change something that already works without breaking the rest.
argument-hint: "<what should be different>"
disable-model-invocation: true
---
Change request: $ARGUMENTS

Change only what this names; leave everything else exactly as it is. The pass list is the one from the last request plus the design rules in CLAUDE.md. Capture how it looks or behaves now, make the change, then compare and show me before and after. If the request contradicts an earlier owner decision in CLAUDE.md, say so in one line, follow the new request and update CLAUDE.md. Privacy, stored-data and key-handling rules are the exception: ask first.
