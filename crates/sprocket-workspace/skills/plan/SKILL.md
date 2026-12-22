---
name: plan
description: Grill the user on a plan until every decision is settled, then write it to an artifact.
disable-model-invocation: true
---

Interview the user relentlessly about the plan they bring until you share one understanding of it.

## Design tree

Map the plan as a design tree, where each decision branches into the decisions that depend on it. The frontier is every open decision whose prerequisites are settled.

Facts are yours to find, and decisions are the user's. Before each round, look up every fact the frontier needs in the code, docs, tools, or web, and hand larger investigations to subagents.

## Rounds

Ask the whole frontier in one round, then end your turn and wait for answers. A question whose answer depends on another question in the same round waits for a later round. Word each question so "yes" accepts your recommendation:

```
**Q1. <title>**: <question, with the options and their trade-offs>

Recommendation: <your answer and why>

---

**Q2. <title>**: ...
```

Each answer reshapes the tree: settled decisions open the branches that hang off them and close the ones they rule out. Recompute the frontier and ask the next round.

## Plan artifact

When the frontier is empty, with every branch visited, every fact looked up, and nothing silently assumed, write the plan to a Markdown file named after its topic and bind it as an artifact. Write it so a fresh agent could carry it out without this conversation: the goal, each decision with its reason, the facts it rests on, the ordered steps, and what is out of scope.

Embed the artifact's card and ask the user to approve it. Their changes reopen the tree, so run rounds on whatever they open and update the artifact. Start implementing only once the user approves the plan.
