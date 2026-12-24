# LABTRACE

**A private memory for your research.** Papers, experiments and findings live in one place, each traced to the evidence behind it, including the attempts that didn't work.

## Why it exists

Good tools already exist for each piece: reference managers store papers, AI readers summarise them, experiment trackers log metrics. What falls between them is what a team *knows*, and why:

- Someone repeats an experiment that failed last year, because the failure was never written down where they'd look.
- A finding keeps being cited after the paper behind it was revised or withdrawn.
- An AI answer looks convincing, and nobody can say later what it was based on.

LABTRACE is built around those three problems.

| What it does | How it works |
|---|---|
| **Checks a whole reference list for retractions** | Give it a thesis, manuscript, `.bib`/`.ris` file or pasted list. DOIs are looked up at Crossref and DataCite; references without one are compared by title with the whole Retraction Watch list. No account needed, and the file isn't kept. |
| **Prepares a retraction declaration** | List your own papers, by hand or from ORCID, and hear when one gets a notice. LABTRACE drafts the statement funders such as India's ANRF ask for; you check it and sign it. |
| **Warns you before you repeat a dead end** | While you describe a new experiment, it is compared with every past one. Similar attempts appear with their outcome and the lesson recorded. |
| **Tells you when a paper is retracted** | Papers with a DOI are checked weekly at Crossref (which includes Retraction Watch data) and DataCite. A retraction or expression of concern flags every finding that rests on that paper, and answers that quote it. |
| **Tells you when evidence moves** | Upload a new version of a paper and each finding that cites it is re-checked, sentence by sentence. Moved text is fine; changed or missing text flags the finding for review. |
| **Shows its working** | Answers come only from your workspace. Each is saved with a receipt: a fingerprint of the question, the answer and the exact source text, which can be re-checked at any time. |
| **Checks AI against its own citations** | If AI writing is enabled, every sentence is compared with the passage it cites. Uncited claims and numbers that aren't in the source are marked. |
| **Surfaces disagreement** | Experiments or findings about the same thing with opposite conclusions are shown side by side. |
| **Keeps an honest history** | The activity log is hash-chained, so an edited, removed or reordered entry is detected. Edited experiments show what changed, including a prediction reworded after the result. |
| **Reminds you to finish the story** | Plans without a result, and failures without a lesson, wait on Home until someone writes them down. |
| **Never overwrites a colleague** | If two people edit the same record, the second is told who changed it and chooses what to do. |
| **Lets work in and out** | Add papers by DOI, arXiv link, PDF, or a BibTeX/RIS export from Zotero, Mendeley or EndNote. Take a finding out as a cited report, or references as `.bib` or `.ris`. **Export everything** is a full backup, original files included, that any LABTRACE server can restore. |

It suits any field. Choose a kind of research (lab, computing, clinical, social, humanities, engineering or general) and the words and suggestions follow: a historian sees "leads" and "dead ends", a clinician "studies" and "as predicted". The data and rules are the same for everyone.

It shows where claims come from. It does not certify that they are true. A reference check never says "all clear": it says what was looked up, what was only compared by title, and what couldn't be checked. A retraction is a fact about a paper, not a verdict on a person, so there is no way to look other people up by name.

## Using it

To check a reference list, open `/check` on the site. For everything else, create an account and you get a private workspace of your own. Nothing is pre-filled: everything in it is yours. To look around first, open the example, a small invented project kept apart from your work. Invite colleagues with a single-use link and choose whether they can edit, or only read. On an iPhone, use **Share → Add to Home Screen** to install it as an app.

There are no password-reset emails. Your recovery code is shown once when you sign up; keep it.

## Running it

### On your own computer

Needs only Node.js 22+. The database runs inside the app and keeps its files in `.labtrace-data`.

```bash
npm ci && npm run local
```

Open <http://localhost:4000>.

### With your own database

Needs Node.js 22+ and PostgreSQL 16 with pgvector.

```bash
cp .env.example .env    # then set DATABASE_URL
```

```bash
npm ci && npm run dev
```

Open <http://localhost:4000>. Database migrations run on start. To run everything in containers, see [docs/DOCKER.md](docs/DOCKER.md).

| Setting | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | none | Required. Holds everything, including original files. |
| `LABTRACE_OPEN_SIGNUP` | `true` | `false` makes the server invitation-only. |
| `LABTRACE_WORKSPACE_STORAGE_MB` | `60` | Space for original files per workspace. |
| `LABTRACE_PAPER_CHECKS` | `true` | `false` turns off lookups, reference checks and the Retraction Watch list. Nothing is then sent to or fetched from Crossref, DataCite or ORCID. |
| `LABTRACE_CONTACT_EMAIL` | none | Optional. Sent to Crossref with each lookup, which gives faster limits. Use an address meant to be public. |
| `TRUST_PROXY_HOPS` | `0` | `1` behind Render or another single proxy. |
| `MOSS_PROJECT_ID`, `MOSS_PROJECT_KEY` | none | Optional: AI-written answers and semantic search. Without them, answers quote your sources word for word. |

### Deploying to Render

`render.yaml` describes the web service and its database. The service must have `DATABASE_URL`; without it the site loads but nobody can sign in. A Render **free** PostgreSQL database expires after 30 days and is then deleted, so use a paid or external one before storing real research. To move to a new database: export each workspace from Settings, point `DATABASE_URL` at the new database, sign up again, and choose **Restore from an export**.

## Data it relies on

[Crossref](https://www.crossref.org) and [DataCite](https://datacite.org) metadata, the [Retraction Watch database](https://gitlab.com/crossref/retraction-watch-data) published by Crossref, and [ORCID](https://orcid.org)'s public API. ORCID's public API is for non-commercial use; a paid service would need their member API.

## Developing

```bash
npm run check && npm test
```

Tests need no setup: each group gets its own temporary database, and they run side by side. Add a word to run only matching groups, as in `npm test -- watched`. If `DATABASE_URL` is set, as in CI, they use that database instead, so it must be disposable and migrated. They create accounts through the real API, including attempts by one person to reach another's data.

- [Architecture](docs/ARCHITECTURE.md): how evidence flows, and where each rule is enforced
- [API](docs/API.md) · [Security](docs/SECURITY.md) · [Data model](docs/DATA-MODEL.md) · [Evaluation](docs/EVALUATION.md)
- [Roadmap](docs/SCALING-ROADMAP.md) · [Target architecture at scale](docs/ARCHITECTURE-AT-SCALE.md)
