# 27. Slow reads are cached across requests with `'use cache'`, keyed by what a person changes

## Status

Accepted.

## Context

Some console reads aggregate raw spans and take seconds on a large project: the Overview's map of
agents and MCP servers runs four such aggregates, about 4 s for a week of a project with 25k MCP
calls. React `cache()` shares a read within one request only, so each visit paid it again.

The console runs with Cache Components (`cacheComponents: true`), so Next's `'use cache'` is
available. Its default handler keeps entries in the memory of each server process. Ratel Cloud
runs two or more app tasks, so a `revalidateTag` or `updateTag` clears the entry on the task that
handles the change only; another task keeps serving the old entry until it expires.

## Decision

- **A read that is slow and can be minutes old is cached across requests with `'use cache'` and a
  short `cacheLife`.** The function takes its key as plain values (project id, window instants)
  and opens its own database connection, inside its own statement timeout. The first such read is
  `readCachedTopology` (`web/src/lib/views/project-entities/topology-cache.ts`): it is read again
  in the background after 5 minutes and is never served more than 15 minutes old.
- **What a person changes is part of the key, not a tag.** The read takes the person-made inputs
  (for the map, the project's agent overrides) as an argument, read fresh on each request with a
  small query. A change gives a new key, so it shows on the next visit on every task. New spans are
  not in the key: they show when the entry is read again.
- **A caller that passes its own database is read directly.** The shared cache cannot hold a
  test's database or a transaction.

## Consequences

- A second visit within the cache life draws the cached widget at once; the first visit on each
  task, and the first after a change, still pays the full read.
- Each task keeps its own entries, so two tasks may show figures a few minutes apart.
- A tag (`cacheTag`) fits only an input that a person cannot change, or a change that may take the
  cache life to show. A shared cache handler would remove this limit; none is configured.
