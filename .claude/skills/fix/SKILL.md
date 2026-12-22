---
name: fix
description: Fix a bug from a screenshot or a short description, with proof.
argument-hint: "<what you saw; attach a screenshot>"
disable-model-invocation: true
---
Problem: $ARGUMENTS

First reproduce it and show me that you did (failing test or screenshot). If it is visual and I attached no screenshot, open the app and find it yourself before asking me. Fix the cause, not the symptom. Show the same check passing afterwards. Run tests as CLAUDE.md says. If it was about the live site, finish by confirming the live site shows the fix (scripts/check_live.sh if the project has it).
