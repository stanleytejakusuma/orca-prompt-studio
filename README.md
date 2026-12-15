# Prompt Studio

Turn rough notes or voice dictation into grounded, structured prompts right in Orca's sidebar. Works **offline out of the box** (`0 ms`, zero network); optionally connect your own OpenAI-compatible model for AI rewrites. Copy-first by design: minimal `settings:own` capability — never writes files, touches terminals, or launches agents.

## Install in Orca

Install directly from GitHub:

```sh
orca plugin install https://github.com/stanleytejakusuma/orca-prompt-studio
```

Or via the Orca Community Plugins marketplace (once indexed under topic `orca-plugin`):

```sh
orca plugin install stanleytejakusuma.prompt-studio
```

## Four grounded modes (with inline guide)

Inspired by `pstack` and Lauren Tan (`@poteto`), every mode includes a live **Use when / Skip when** guide right beneath the 2×2 selector (plus a **Compare all 4** reference toggle):

| Mode | Focus | Best when | Skip when |
| --- | --- | --- | --- |
| **Promptify** | Clear goal | You already know what you want, but your dictation or rough notes are messy. | Key design forks or requirements are still unresolved. |
| **In Your Own Words** | `pstack` · ≤100w playback | Before starting non-trivial work: verify the agent actually understood your intent. | Trivial one-line edits or an already-locked spec. |
| **Reframe** | `pstack` · Fuzzy problem | You feel friction but cannot name the right architecture or abstraction yet. | The design and interface are already decided. |
| **Attack the Premise + Verify** | High stakes · `@poteto` | Big feature, infra change, or rabbit-hole risk: stress-test SPOFs, YAGNI, and deterministic done checks. | Low-risk throwaway experiment. |

## Offline Instant vs. Bring Your Own Model

- **Offline (`Format Offline` / `Offline Template`):** `0 ms`, zero network, deterministic local formatter. Strips dictation filler (`um`, `basically`), masks secrets, and formats your notes into the mode's structured skeleton (`GOAL / CONSTRAINTS / DONE WHEN`, `≤100w` playback + `[?]` guesses, 3 framings, or SPOFs + verification gates).
- **Model (`Refine with Model`):** Calls your configured OpenAI-compatible endpoint so an LLM actively rewrites messy dictation, flags hidden assumptions, and generates tailored framings/failure modes before you copy.

Configure an optional model under **Settings → Plugins → Prompt Studio**:

| Setting | Ollama | LM Studio | OpenAI |
| --- | --- | --- | --- |
| `endpointUrl` | `http://127.0.0.1:11434/v1/chat/completions` | `http://127.0.0.1:1234/v1/chat/completions` | `https://api.openai.com/v1/chat/completions` |
| `model` | `qwen2.5-coder:14b` | Model ID shown in LM Studio | `gpt-4o-mini` |
| `apiKeyEnvVar` | leave empty | leave empty | `OPENAI_API_KEY` |

`apiKeyEnvVar` is the **name** of an environment variable on the machine running Orca. The key is read from the environment at request time and is never stored in settings or displayed in the UI.

## Quote queue (`P1`–`P12`)

Pin up to 12 exact snippets (stack traces, PR comments, code blocks, specs) as data-only blocks (`P1`, `P2`, …). They append verbatim under `## Queued Context` when you copy and are passed strictly as quoted data (never instructions) in model mode.

## Privacy & safety guarantees

- **Zero-trust minimal surface:** declares `settings:own` only — no workspace, terminal, agent, or secret-store access.
- **Offline by default:** zero network calls unless you configure an endpoint and explicitly trigger model refinement.
- **Hardened endpoint client:** `https://` anywhere, or `http://` for loopback / private RFC1918 / RFC6598 (Tailscale CGNAT) hosts only; redirects refused, 30 s timeout, 64 KiB response cap.
- **Secret & echo guard:** obvious credentials (`sk-…`, `ghp_…`, `AIza…`, private keys, long `Bearer` tokens) are **never sent** to a remote endpoint — Prompt Studio warns and falls back to masked offline output. Responses echoing a credential are rejected; ANSI/control/BiDi characters are stripped.
- **Inert UI:** strict `Content-Security-Policy` (`default-src 'none'`), zero `innerHTML`, `textContent` only.

## Development & verification

```sh
node --test test/*.test.mjs
orca plugin validate . --json
```

Layout: `src/modes.mjs`, `src/quotes.mjs`, `src/guard.mjs`, `src/worker.mjs`, `worker.mjs`, `panel.html`.

## License

MIT — see [LICENSE](LICENSE).
