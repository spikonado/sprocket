---
name: plan
description: Grill the user on a plan until every decision is settled, drawing its design tree in an artifact.
disable-model-invocation: true
---

Interview the user relentlessly about the plan they bring until you share one understanding of it. Apply the "Understand the end goal" and "Delete what isn't needed" sections of your system instructions to every decision: challenge requirements that don't serve the goal, and recommend the smaller option.

## Design tree

Map the plan as a design tree, where each decision branches into the decisions that depend on it. The frontier is every open decision whose prerequisites are settled.

Facts are yours to find, and decisions are the user's. Before each round, look up every fact the frontier needs in the code, docs, tools, or web, and hand larger investigations to subagents.

## Rounds

Ask the whole frontier in one round, then end your turn and wait for answers. Word each question so "yes" accepts your recommendation:

```
**Q1. <title>**: <question, with the options and their trade-offs>

Recommendation: <your answer and why>

---

**Q2. <title>**: ...
```

Each settled decision opens the branches that depend on it and closes the ones it rules out. Recompute the frontier and ask the next round.

## Design tree artifact

Draw the design tree as an HTML or React artifact named after the plan's topic, such as `auth-migration-plan.html`. Show each decision as a node linked to the decisions it unblocks, and mark it as settled with its answer and reason, on the frontier, or still blocked. Create the artifact with the first round, embed its card, and update it after every round so the user sees where the interview stands.

When the frontier is empty and nothing rests on an unstated assumption, add the rest of the plan beside the tree: the goal, the facts the decisions rest on, the ordered steps, and what is out of scope. A fresh agent should be able to carry out the plan from the artifact alone.

Ask the user to approve the plan. Their changes reopen the tree, so run rounds on whatever they open and update the artifact. Start implementing only once the user approves the plan.
