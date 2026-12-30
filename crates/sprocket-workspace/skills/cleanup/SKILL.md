---
name: cleanup
description: Use to clean up designs and code.
disable-model-invocation: true
---

## Who runs it

If you're working in a fresh context, do the task yourself. Otherwise, spawn a subagent and give it only the paths or PR to clean up and the name of this skill, so it judges the work without your reasoning. If you can't spawn a subagent, skip the task.

## Task

Go through the requested designs and code and fix every place that breaks your system instructions' "Code and design quality" and "Writing style" sections. When cleaning up a PR, work from its full diff against the base branch. Remove compatibility added only for earlier revisions of the PR when no supported consumer or existing data needs it.
