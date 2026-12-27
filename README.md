# AI Friends

Run `python app.py` with Python 3.11 or later and open http://127.0.0.1:7341. The app has no third-party Python or JavaScript dependencies in this first slice.

- **Ollama:** Start Ollama, download a model such as `llama3.2`, and use the exact model name in the friend editor. Set the service URL under **Connection settings**.
- **OpenAI:** Set `OPENAI_API_KEY` in the launching environment and select OpenAI and your model in the friend editor. The key is read from the environment.
- **Profiles:** Set a name, role, age, appearance, personality, provider, and context budget. Upload a portrait to create a square thumbnail stored with the friend. The text profile is used for chat generation.
- **Memory:** Use **Remember** on a message or add a memory in the sidebar. Pinned memories and standing instructions are prioritized, and SQLite FTS5 retrieves matching memories. Editing or forgetting a memory changes the memory library. Original chats are stored separately.

On Windows, the library is kept in `%LOCALAPPDATA%\AI Friends`. Set `AI_FRIENDS_DATA` to use another directory. Use `--port` to change the listening port.

This slice covers local one-to-one chat, editable memories, and friend profiles. The [architecture](ARCHITECTURE.md) describes subsequent work including configurable tools, story export, and packaging.

To review automatic memory suggestions, enable **Suggest memories with local Ollama** on a friend using Ollama. New messages are processed in the background and suggestions appear in the memory sidebar. Review, edit, save, or dismiss each suggestion.

Use **Set place** in the chat header to move the current conversation. Hotel, Beach, and School are included. You can create or edit reusable places with a name and description.


For semantic recall, install an Ollama embedding model (for example, `ollama pull embeddinggemma`) and enter its exact model name under **Connection settings**. A background worker indexes saved memories locally. Search combines keyword results with cosine similarity once the index starts filling.

Use **Manage history and memory** on a friend's profile panel to clear their conversations or their saved memories and pending suggestions. Clearing memories leaves past chat messages intact. Clearing history keeps saved memories.

Enable **Summarize older turns in long chats** in a friend's profile to include a compact set of excerpts when recent turns fill the context budget. Excerpts are selected from the latest 500 messages in the current chat and assembled from the current transcript for each reply. Saved memories provide cross-chat recall.


In a group chat, use **Remember for group members** on a message to save an editable takeaway for the participants you select. They can recall it in future one-to-one chats. The recipients share one record, so corrections apply to everyone. Clearing one friend's memory library removes that friend's access.

In a one-to-one chat, use **Ask another friend** on a message to ask another friend to speak directly to your current chat partner. Their message appears under their name. Send your next message when you're ready for your chat partner to respond. **Save the exchange for both friends** gives both friends access to one shared memory.

**Friend’s note** is a profile field that applies across chats. **Director’s note** applies only to the selected friend in the current conversation. Use it to guide mood, decisions, or actions for the next successful reply or until cleared. Director’s notes stay outside the transcript.


## SwarmUI image generation

1. Start SwarmUI and save its URL under **Connection settings** (default http://127.0.0.1:7801). For an accounts-enabled instance, set **SWARMUI_TOKEN** before starting AI Friends.
2. Open **Connection settings → Image model configurations**. Create a named configuration and use **Load choices from SwarmUI** to populate checkpoint, sampler, scheduler, VAE, and LoRA choices. You can also enter the exact names manually. Enter one LoRA per line as `model | weight`.
3. Assign the configuration in **Edit friend → Image model configuration**. Use **Generate image** in the Images panel. Optionally describe what you want, or let the friend illustrate the current scene.

AI Friends uses the friend's text model to write a visual prompt and submits one render in a separate worker. The panel shows queued, writing prompt, generating, completed, failed, and interrupted jobs. Results are stored with the local library.

For a friend with a tool-capable Ollama chat model, enable **Allow image requests in chat** in the friend editor and assign an image configuration. An explicit chat request can queue one image using that configuration. The **Generate image** button remains available for any configured friend.


In a group chat, type **@name** and send to address that participant, or choose **Ask everyone** to give each member one turn. Each later speaker sees earlier replies in the round, subject to their context limit.

## Stories

Mark a friend as a **Storyteller** in their profile. Click **Save as story** on one of their replies. Open **Stories** to edit drafts, view older revisions, or export the current editor text as Markdown. Saving an older revision creates a new revision. Story drafts remain available if the original chat or friend is deleted.

Open a saved revision and choose **Illustrate story**. Select a friend with an assigned SwarmUI configuration, then use **Suggest scenes** or **Add scene manually**. Review each prompt and queue it. Images are attached to their revision and paragraph. **Export illustrated Markdown ZIP** includes the saved text and all completed images linked at the selected paragraphs.

Use **Regenerate** to review and queue another variation of an illustration. **Use in export** picks the version included after that paragraph. By default the latest completed image is used.

## Backup and restore

Open **Connection settings → Backup and restore** and choose **Download library backup**. The SQLite snapshot includes conversations, memories, profiles, settings, stories, and generated images. Credentials supplied through environment variables stay with the machine.

To restore, choose an AI Friends backup file (up to 1 GB), select **Stage restore**, and confirm. Stop the running app and launch it again. The restore replaces the active library after saving a timestamped pre-restore snapshot in the data directory. You can cancel a staged restore before restarting.

## Portable Windows package

Extract **AI-Friends-Windows-amd64.zip** and open **Start AI Friends.cmd**. The launcher uses a dedicated Microsoft Edge window. Closing it stops the server and the launcher console. The package includes CPython. Set up your own Ollama or SwarmUI instance or supply your own OpenAI API key.

To rebuild the ZIP, run `python build_windows.py` on Windows with a standard CPython installation. The builder includes the runtime and application files and writes to `dist`. Use `--output` for a different destination.

## Friend capabilities and shared memory

Open **Edit friend → Capabilities** to enable the tools that friend may use. Open **Friend tools** from the sidebar to run an enabled capability explicitly. The app checks the friend's permissions before executing any tool.

- **Search web** uses Brave Search. Set `BRAVE_SEARCH_API_KEY` before launch.
- **Search scientific papers** uses Crossref metadata and DOI links.
- **Read a link** accepts public HTTPS pages containing HTML or plain text.
- **Summarize a document** accepts pasted text, text files, and Word DOCX files up to 300 KB. Long inputs are summarized up to the first 30,000 extracted characters.
- **Read and summarize email** accepts pasted messages, EML files, or the ten most recent messages from a configured read-only IMAP inbox. Set `AI_FRIENDS_IMAP_HOST`, `AI_FRIENDS_IMAP_USER`, and `AI_FRIENDS_IMAP_PASSWORD` before launch. Summaries use the selected friend's model provider.
- **Draft an email** produces editable text for the user to copy or download.
- **Create a presentation** produces a downloadable standalone HTML slideshow and its text outline.
- **Schedule** stores tasks and events in the app and exports individual entries as ICS files for calendar import.

Enable **Auto-save facts, events, and preferences locally** for a friend using local Ollama. The worker saves those records in SQLite. It keeps suggestions classified as secrets or instructions for review, and puts other candidates from a message flagged as secret into review as well. **Scan earlier chats for memories** queues up to 100 unprocessed messages at a time and saves eligible pending suggestions when auto-save is active. Embeddings affect recall after saving.

Use **Friend groups** to create a reusable roster independently of group chats and add memories that its members can recall in their own conversations. In **Generate image**, draft a prompt from the scene or write one directly. Review the positive and negative prompts before queuing the render.

Under **Edit friend → Capabilities**, enable **Search web** and choose **Off**, **Ask first**, or **Allow when useful** for **Web search during Ollama chat**. This requires a tool-capable Ollama chat model and `BRAVE_SEARCH_API_KEY`. In Ask first mode, AI Friends shows the exact query before sending it. The model can use up to one search per reply. On-device-only context is excluded from in-chat web search. Manual web search is also available from Friend tools.

## Release versions

The baseline is **0.1.0.0**. Versions use **Major.Minor.Revision.Build**. Major marks a major feature or overhaul, Minor marks a smaller feature change, and Revision marks a fix to an existing feature. The Build number increments independently on normal packaging runs, including when a release component changes.

Use `python build_windows.py --bump major`, `--bump minor`, or `--bump revision` to classify a release. Major resets Minor and Revision, and Minor resets Revision. Use `--current-version` to reproduce an existing build. The sidebar **About** box, `python app.py --version`, and the ZIP's **ABOUT.txt** all show the release.

## Photo understanding

Install a local Ollama vision model and enter its exact name under **Edit friend → Local Ollama vision model**. For a small option, try `hf.co/ggml-org/SmolVLM-256M-Instruct-GGUF:Q8_0`. Use **Attach photo** in a one-to-one chat with a local Ollama friend. The reader puts an editable **Photo description** above the composer. Send it as labeled reference text. When you send the description, AI Friends saves a 1080 × 1080 JPEG with black padding linked to that chat message. Double-click the generic photo icon to open the image and description. Deleting the message or chat history also deletes its stored photo. The chat model receives the description as text and does not receive the saved JPEG. Existing backups may contain copies. Photo conversations remain restricted to the local chat provider.
