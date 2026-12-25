---
name: ravufeed
description: RSS, Atom, RDF and JSON Feed items through the ravufeed MCP tools.
---

New items from a subscribed feed arrive as a `feed` event line like:

`studio: 2 new items`
`- Release notes (2026-01-01T00:00:00.000Z)`
`  https://example.test/release`
`  What changed in this release.`

The event shows up to 10 items inline with their titles, links and summaries. Items seen on the first poll after subscribing are stored without an event, so nothing is announced twice.

There is nothing to configure ahead of time. Subscribe to feeds the user asks for, or ones you discover yourself, with `subscribe`. Give it a feed URL, or a webpage URL and it finds the feed linked from that page. It names the feed from its title unless you give a `name`, stores its current items straight away, and starts polling it. Remove a feed you no longer want with `unsubscribe`.

A feed can be noisy. Tune it with `update_feed`: `include` terms keep only items that mention them, `exclude` terms keep items that mention them out, and `poll_interval_ms` and `cap` change how often it is polled and how much an event carries. Matching is case-insensitive, over the title, summary, content and author.

Use the tools to look beyond the events. `list_items` lists recent stored items, optionally for one `feed`, with a `limit`, or filtered by `query` text matching the title, summary or full content. Each listed item shows its `feed` and `id`. `get_item` reads one stored item in full, including its cleaned plain-text `content`, by `feed` and `id`.

`refresh` polls a feed again right away instead of waiting for the next scheduled poll: give it a `feed` name to poll just that one, or leave it out to poll every subscribed feed. `status` shows each subscribed feed with its address, poll interval, cap and include and exclude terms, plus its last poll, failure count and current error.
