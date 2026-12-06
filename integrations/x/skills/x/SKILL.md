---
name: x
description: >-
  X (Twitter) posts, search, users, bookmarks, DMs, media, lists, and developer
  billing through the connected X MCP. Use when posting or searching on X,
  looking up a handle, managing bookmarks or DMs, or otherwise acting on the
  user's X account.
---

The X integration is the hosted MCP at `https://api.x.com/mcp`. Call its tools; do not shell out to `xurl` or invent REST calls.

The connection is authorized with the full X scope set, including DMs and developer-billing tools. Use those tools when the user asks for that work.

## Common paths

- Search posts, then fetch a post or its likers, reposters, or quoters.
- Resolve a handle or the signed-in user, then read that user's posts, timeline, or mentions.
- List, add, or remove bookmarks and bookmark folders.
- Upload media first, then pass the returned media IDs when creating a post.

## Posts

X measures post length with its own weighted character rules, not a raw code-unit count. If create-post rejects the text as too long, shorten it and retry. Unpaid accounts cap at 280; paid accounts can be longer.

## Writes

Writes count against the user's X API credits and rate limits. Back off on `429`. Confirm before posting, sending a DM, or changing developer billing.
