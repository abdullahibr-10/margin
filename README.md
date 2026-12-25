# Margin

A paper reader for laptop and iPhone. Papers are filed by theme, then topic. You can highlight, write notes, and ask an AI helper about anything on the page. Everything except the AI's answers works without internet.

There is no server and no build step. It is a set of plain files that a browser installs as an app.

## 1. Put it online once

An iPhone installs web apps only from an https address. GitHub Pages is free. Only the app's code goes there, never your papers.

```bash
cd margin
git init -b main && git add . && git commit -m "Margin"
gh repo create margin --public --source . --push
gh api -X POST repos/{owner}/margin/pages -f "source[branch]=main" -f "source[path]=/"
```

Without the `gh` tool: create a public repository called `margin`, push these files, then choose Settings, Pages, Deploy from a branch, `main`, `/ (root)`.

After a minute or two the app is at `https://YOURNAME.github.io/margin/`.

To try it on the laptop first, run `python3 -m http.server 8000 --bind 127.0.0.1` in this folder and open http://localhost:8000. That copy has its own separate library.

## 2. Install it

- **Laptop:** open the address in Chrome or Edge and click the install icon in the address bar.
- **iPhone:** open the address in Safari, tap Share, then Add to Home Screen. Open it from the Home Screen before you add papers or keys, because Safari and the Home Screen app keep separate storage.

Open it once with internet. From then on it starts offline.

## 3. Connect the free AI

Margin starts with Google's Gemini free tier. It costs nothing and needs no card.

1. Open https://aistudio.google.com/apikey, sign in, and create an API key.
2. Do **not** turn on billing for that Google project. Without billing it cannot charge you. It only refuses requests when the free limit is reached.
3. In Margin: Settings, AI helper, Set up. Paste the key, press Test, then Save. Do this on each device.

When the first model reaches its limit, Margin switches to the backup model. Google sets the limits per model and changes them, and shows yours in AI Studio. If a model name stops working, press Find models and pick another Flash model.

Keep your key to yourself. Google's terms do not allow offering an app on the free tier to other people in the EU, so anyone else who uses your Margin address should bring their own arrangement.

Other choices under "Add a helper": Groq (free, small limit), OpenRouter (has some free models), Claude and OpenAI (paid), Ollama and LM Studio (free, on the laptop), or any OpenAI-compatible server. Keys stay in the browser's storage on the device, which is not encrypted.

GitHub Models, the free AI that used to come with GitHub accounts, was shut down on 30 July 2026. Copilot Student is made for GitHub's own tools and editors, so Margin does not use it.

### AI without internet, on the laptop

```bash
ollama pull MODEL        # choose a small one if there is no graphics card
sudo systemctl edit ollama
```

Add these lines, then run `sudo systemctl restart ollama`:

```ini
[Service]
Environment="OLLAMA_ORIGINS=https://YOURNAME.github.io"
Environment="OLLAMA_CONTEXT_LENGTH=16384"
```

In Margin, add the helper "Ollama on this laptop" and click Find models. Use Chrome or Edge, and allow access to local devices if the browser asks. Small models make more mistakes, above all with equations.

The iPhone cannot reach this model. Questions asked offline there are kept and answered when the phone is back online with the app open.

## 4. Sync laptop and phone

1. Create an empty **private** repository, for example `margin-library`.
2. On GitHub: Settings, Developer settings, Fine-grained tokens. Give the token access to that repository only, with Contents set to Read and write.
3. Enter the repository and token under Settings, Sync, on both devices.

Margin syncs when it opens, shortly after changes, and when you press the sync line. If the same note is edited on both devices before a sync, the later edit wins. A deleted PDF disappears from the library but stays in the repository's git history. PDFs over 95 MB are not synced.

## 5. Add papers from an arXiv link

arXiv does not let web apps download papers directly. Your private sync repository can do it for you, with GitHub Actions. This needs step 4 first.

1. In your **private** sync repository on GitHub, choose Add file, Create new file.
2. Name it `.github/workflows/arxiv.yml`.
3. Paste the contents of `arxiv-helper/arxiv.yml` from this folder and commit.

Then use Add papers and paste a link. The paper usually arrives within a minute or two, with title, authors and year filled in. Private repositories include a monthly allowance of free Actions minutes, and each fetch uses about one.

## What is sent where

- **AI helper:** your question, the paper's text, recent questions on that paper, "About you", and sometimes a page image. Do not send papers you must keep confidential, such as ones you are reviewing, to a cloud helper.
- **GitHub, only if you set up sync:** PDFs, notes, highlights, conversations.
- Nothing else leaves the device.

## Changing the code

| File | What it does |
|---|---|
| `js/ai.js` | AI services, prompts and starter questions |
| `js/extra.js` | arXiv, sorting, BibTeX, asking several papers, review cards, reading aloud |
| `js/chat.js` | conversation and offline queue |
| `js/pdf.js` | PDF viewer |
| `js/reader.js`, `js/app.js` | reading screen, library screen |
| `js/sync.js` | GitHub sync and backup |
| `css/app.css` | look |

After any change, run `python3 tools/build.py` and push. Installed copies then offer an update.

Bundled libraries: PDF.js, KaTeX, marked, DOMPurify, and the Literata and Schibsted Grotesk fonts, each under its own open-source licence.
