---
name: brief
description: Turn a rough one-line request into the full problem with a pass list and a self-check, then do it.
argument-hint: "<what you want, in any words>"
disable-model-invocation: true
---
Rough request: $ARGUMENTS

Before building, write a short brief (under 12 lines): the whole problem and who it is for; the pass list the result will be judged on (testable items); how you will check each one yourself (test, screenshot at phone size, published source); what must not change; anything you are assuming.

Ask me only if a wrong assumption would waste most of the work, or it costs money, publishes something or cannot be undone. Otherwise start at once and do the whole job: don't stop after a plan or a first piece. Any facts shown to users must be checked against a source in this same run, not from memory.

Finish with the pass list marked pass / fail / not checked. If other people will see it, run the fresh-eyes agent first (CLAUDE.md).
