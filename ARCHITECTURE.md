# AI Friends architecture

AI Friends is a personal application distributed as independent installations. Each installation owns its SQLite library and model settings. Start with a Windows-first launcher, a loopback Python/FastAPI backend, and a React/TypeScript interface. Keep the UI and API on the same origin. Build the UI into the package and store user data outside the installation directory so upgrades preserve it. Ollama is a separately installed runtime. OpenAI is an optional connection using the user's credentials.

## Component model

```mermaid
flowchart LR
    UI[Chat, settings, memory editor, stories] --> API[Local API]
    API --> Chat[Chat coordinator]
    API --> Memory[Memory service]
    API --> Consult[Consultation service]
    API --> Stories[Story service]
    Chat --> Context[Context assembler]
    Context --> Memory
    Chat --> Models[Model gateway]
    Chat --> Tools[Tool dispatcher]
    Tools --> Memory
    Tools --> Consult
    Tools --> Stories
    Tools --> Images[Image job service]
    API --> Images
    Images --> Store
    ImageWorker[Image worker] --> Images
    ImageWorker --> ImageProvider[Image provider adapter]
    ImageProvider --> SwarmUI
    ImageWorker --> Assets[Local image assets]
    Chat --> Store[Repositories and transactions]
    Memory --> Store
    Consult --> Store
    Stories --> Store
    Jobs[Durable job worker] --> Store
    Jobs --> Memory
    Jobs --> Models
    Models --> Ollama
    Models --> OpenAI
    Store --> SQLite[(SQLite and FTS5)]
```

| Component | Owns | Contract |
|---|---|---|
| Local API and UI | Chat stream, settings, edit forms, approval prompts, export | Typed commands and events. UI receives content, progress, errors and memory references. |
| Chat coordinator | One-to-one and group turn scheduling, retry and cancellation | Starts a turn with conversation, speaker and request IDs. Calls context assembly and the model gateway. Persists explicit pending, completed, failed or canceled state. |
| Context assembler | Budget and prompt composition | Takes a snapshot of the turn, speaker profile, audience and model capabilities. Returns ordered context items and source IDs. |
| Memory service | User edits, candidate review, retrieval and sharing | Searches with a mandatory audience and provider scope. Writes use expected revisions to detect conflicts. |
| Model gateway | Provider and model-specific wire formats | Exposes capability discovery and streamed generation with normalized text, tool requests, completion and errors. Structured extraction is a separate operation. |
| Tool dispatcher | Tool schema registration and execution policy | Checks global and per-friend settings, arguments, audience and approval before invoking application services. |
| Consultation service | Cross-friend requests and replies | Stores a consented excerpt, requested friend and status. Schedules a bounded turn for the recipient and publishes the result with explicit access for both friends. |
| Story service | Versioned story drafts and export | Uses independent story revisions. Markdown is the first export format. |
| SQLite repositories and worker | Transactions, migrations, durable jobs, backups and FTS5 indexes | Repositories expose domain records. A worker claims and retries jobs using stable IDs. Provider HTTP calls happen outside transactions. |

The composition root wires interfaces to SQLite repositories and provider adapters. Business components consume the interfaces they need. Keep the database in the backend and use explicit commands for writes. Tests can substitute deterministic model and tool adapters and use a temporary SQLite database for integration cases.

## Chat and memory flow

1. Save the user message and its extraction job in one transaction. Deduplicate client retries by request ID. Make **Remember this** a direct write with immediate feedback. Give each friend a versioned profile with tone, expressiveness, example replies, provider and supported generation settings.
2. Determine the speaker and current audience. Load permitted recent turns, relevant pinned records and SQLite structured or FTS5 matches. Add a bounded older-chat summary if enabled. Keep optional local embedding retrieval behind the memory search interface.
3. Fit context within the model's effective budget, including tool schemas, bounded tool results and reserved output. Show context sources and surface overflow when priority context cannot fit. Treat retrieved text as data and enforce sharing through application logic.
4. Send the request through the model gateway. When the model requests a tool, validate the call and resume with its result within a bounded call budget. Persist a completed reply only after generation finishes. Keep a failed or interrupted turn retryable.
5. Extract candidate memories asynchronously from the authorized source message and a short surrounding window. Validate the candidate schema and preserve source IDs and date precision. Ask for review on conflicts or sensitive inferred entries. Give explicit user edits priority and enforce that rule again when a background job commits.

The durable schema includes friend profiles, conversations, participants, messages, memories, memory sources and grants, summaries, consultations, tool approvals, jobs, stories and story revisions. Build FTS indexes transactionally from the authoritative tables. Track source and revision dependencies so edits, deletion and revoked sharing invalidate stale derivatives.

Group turns use explicit speakers and one serialized turn sequence per conversation. A consultation issues a new, bounded turn scoped to the approved excerpt and recipient. The service prevents nested consultations and duplicate delivery. Only the authorized exchange is available to both friends afterward. Model-generated replies and summaries inherit relevant source restrictions.

Expose tools as **Off**, **Allow**, or **Ask first**. Start with memory search, permitted transcript search, time, memory changes, consultation and story actions. Bind approval to the exact operation, arguments and turn. Offer explicit UI actions for memory edits, consultations and exports even with models lacking tool capability. Keep document and web search opt-in additions.

## Asynchronous image generation

The chat workspace has a right-hand **Images** panel scoped to the active conversation, with a collapsible drawer on narrow screens. Each image card links back to the originating message and shows its model configuration title, job status, and resulting image. Pending cards survive navigation and restart. Image updates travel through a separate job event stream or polling endpoint, so the composer and chat stream remain usable throughout generation.

| Component | Contract |
|---|---|
| Image settings | Configure the SwarmUI URL (default http://127.0.0.1:7801) and optional credential. The Model Configurations library holds any number of reusable configurations. In the friend editor, select one saved configuration to enable image generation for that friend. |
| Text model and tool dispatcher | When the user asks for an image, the text model produces a bounded visual prompt using the request and permitted conversational context. The app resolves the speaking friend's assigned configuration. The dispatcher validates the generated prompt and configuration. The same prompt-writing flow is available via an explicit **Generate image** UI action when the text model lacks native tool calling. |
| Image job service | Persist the prompt, conversation and source message IDs, configuration revision and resolved parameters, and status in SQLite. Deduplicate tool replays using the originating request and operation IDs. Return the job ID immediately so the text response can continue. |
| Image worker and adapter | Run generation in a separate bounded queue. The SwarmUI adapter obtains a session with GetNewSession and calls GenerateText2Image with images fixed at 1. Optional WebSocket integration can later surface real progress. |
| Asset storage | Copy the returned image into the installation's local data directory. Validate the response type and size and restrict asset fetches to the configured SwarmUI origin. Serve the saved image through the local app using its asset ID. |

Send SwarmUI the generated visual prompt and validated configuration parameters. The prompt writer gets only context authorized for the conversation and configured destination. Treat a remote SwarmUI URL as a separate data destination and exclude local-only material from prompts sent there. The text model cannot set endpoint URLs, credentials, arbitrary provider parameters, or image count.

Use queued, generating, completed, failed and interrupted states. On an invalid SwarmUI session, renew it and retry. If a timeout or restart occurs after submission and no result can be recovered, mark the job interrupted and offer an explicit retry. This avoids silently starting a second render when provider completion is uncertain. Start with one concurrent image job per installation. Chat and image generation remain independent at the application level, though Ollama and SwarmUI may compete for GPU memory and slow each other down.

Verify that a mock SwarmUI receives exactly one image request per accepted operation under normal execution and tool replay. Send another chat message while rendering, switch conversations, and confirm the image returns to its original conversation. Cover invalid configurations, expired sessions, unavailable servers, interrupted jobs, restricted context, and a live generation against the configured SwarmUI installation.

### SwarmUI model configurations

**Settings → Image Generation → Model Configurations** supports creating, editing, duplicating, and archiving configurations. Multiple friends can share a configuration. Each friend has at most one assignment, and generation requires that assignment. Use a stable configuration ID so renames preserve assignments. Show affected friends before archiving and let the user reassign them. Edits apply to future requests. Queued and completed jobs keep their original configuration snapshot.

| Field | Behavior |
|---|---|
| Title | User-facing name in the library, friend editor and image panel. |
| Model name | Exact checkpoint identifier exposed by the connected SwarmUI instance. |
| Resolution | Width and height in pixels. |
| Steps and CFG scale | Explicit generation values or the server default where supported. |
| Sampler and scheduler | Separate selections from the instance's advertised choices. |
| VAE | Use the server default or select an explicit VAE. |
| LoRAs | An ordered list with zero or more entries. Each entry has a LoRA model ID and weight. Support adding, removing, and reordering rows. |
| Negative prompt | Optional saved text passed separately when supported by the selected model and workflow. |
| Partial positive prompt | Optional fixed prefix for score tags or style tokens. Append the model-written scene prompt to this prefix in the backend. |

Use SwarmUI model discovery and ListT2IParams to populate available choices and validate provider-specific settings. Encode LoRA IDs and weights in matching order using the connected instance's parameter format. Flag unavailable checkpoints, VAEs, LoRAs and unsupported parameters before submitting a job. When an assigned configuration is unavailable, show how to repair or change the assignment.

For example, a configuration titled **Illustrated stories** could use the partial positive prompt `score_9, score_8_up`. When the text model writes `a fox reading by lantern light`, the backend sends `score_9, score_8_up, a fox reading by lantern light` as the positive prompt, with the saved negative prompt and LoRAs included separately. The text model writes only the scene description. The backend applies the friend's assigned configuration and fixes the output count at one.

Verify that assigning two different configurations to two friends produces the corresponding SwarmUI payloads, including ordered LoRA weights, positive and negative prompts, and exactly one image per job. Verify that edits made during rendering affect only subsequent jobs.

## Validation and limitations

| Risk or constraint | Design response and acceptance check |
|---|---|
| Automatic memory capture can miss important information | Test extraction on multi-fact messages, conflicting facts, names, dates and secrets. Verify explicit saves survive restart and provider changes. Measure retrieval success and correct use in replies separately. |
| Small local models can miss a supplied memory or make invalid tool calls | Probe the installed model, validate tool arguments and cap loops and result sizes. Test an unsupported model, invalid arguments, cancellation, and a small context with a long tool result. |
| Keyword search can miss paraphrases | Compare structured plus FTS5 retrieval against a labeled set of real chats, including multilingual names and indirect references. Add local embeddings if the baseline misses important cases. |
| Old content can reappear after edits or deletion | Invalidate summaries and dependent indexes by revision, suppress re-extraction from affected source passages, and filter those passages out of automatic context. Provide separate transcript redaction. Test delayed jobs, recent turns, summaries and transcript tool access after a change. Existing exports, older backups and content already sent to a provider have separate lifecycles. |
| Private memory can leak across audiences or providers | Apply the same policy to prompt assembly, tool outputs, jobs and derived content. Test private memory in group chats, local-only content with OpenAI, and revoked consultation access. Keep provider secrets in the OS credential store and off logs. |
| SQLite allows one writer at a time | Use short transactions, bounded busy retries, and a current patched SQLite runtime on a local disk. Verify FTS5 in the shipped build. Test a simultaneous chat save, memory edit and worker commit. Use the online backup API and test restoration and upgrade migrations. |
| Retries and crashes can duplicate side effects | Persist tool and consultation operation IDs. Commit local changes with their completion record and test interruption before and after commit. Provider requests can still incur duplicate usage after an ambiguous network failure. |
| Loopback is accessible to other local software | Bind only to loopback and protect API mutations with a per-launch session secret and Origin/Host checks. Serve sanitized rich text and validate the packaged launch flow. SQLite lives under the OS user's file permissions. |
| Hardware and packaging differ across machines | Treat context size and local model latency as measured properties of the user's installation. Test on a clean Windows install, with Ollama absent, with a valid local model, and with OpenAI settings. |

SQLite WAL and backup behavior, FTS5 search, and Ollama tool message flow were checked against the official documentation. Implementation, runtime performance, and end-to-end provider behavior still require verification.

## Build order

1. Local shell, migrations, friend profiles, provider settings and one-to-one chat with sanitized Markdown, code blocks and streaming.
2. Memory editor, durable extraction jobs, FTS5 retrieval, context budgeting and memory references. Verify correction, deletion, restart and privacy before extending chat.
3. Configurable tools, group turn scheduling, cross-friend consultation and versioned story export. Add the SwarmUI image panel and background jobs as an independent slice after chat and provider settings.
4. Windows packaging, backup and restore, clean-machine validation and recall evaluation. Add optional embeddings only where the evaluation shows a gap.

## References

- [SQLite write-ahead logging](https://sqlite.org/wal.html)
- [SQLite FTS5](https://sqlite.org/fts5.html)
- [SQLite online backup](https://sqlite.org/backup.html)
- [Ollama context length](https://docs.ollama.com/context-length)
- [Ollama tool calling](https://docs.ollama.com/capabilities/tool-calling)
- [OpenAI Responses API](https://developers.openai.com/api/reference/responses/overview)
- [SwarmUI API](https://github.com/mcmonkeyprojects/SwarmUI/blob/master/docs/API.md)
- [SwarmUI image generation and parameter discovery](https://github.com/mcmonkeyprojects/SwarmUI/blob/master/docs/APIRoutes/T2IAPI.md)
