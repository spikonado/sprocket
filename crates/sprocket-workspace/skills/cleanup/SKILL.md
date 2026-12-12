---
name: cleanup
description: Use to clean up designs and code.
disable-model-invocation: true
---

## Who runs it

- Only these models are allowed to run the task: Claude Opus 5.5, Gemini 4 Neon, GPT-6.3 Astra, and Muse Wonder Full.
- If you are any of these models and are working in a fresh context, do the task yourself.
- Otherwise, spawn a subagent of one of these models to do it.
- If you can't spawn any of these models, skip the task.

Give the subagent only the paths or PR to clean up and the name of this skill, so it judges the work without your reasoning.

## Task

Go through the requested designs and code and fix every place that breaks your system instructions' "Code and design quality" and "Writing style" sections. When cleaning up a PR, work from its full diff against the base branch. Remove compatibility added only for earlier revisions of the PR when no supported consumer or existing data needs it.
