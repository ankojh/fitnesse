# Fitnesse

Fitnesse is a personal web dashboard that reads Fitbit Air data and suggests when to take a break. It is a Cloudflare Worker serving an API and a React app, with demo mode for local development. It suggests breaks; it is not a medical device or a health dashboard.

## Run locally

```sh
npm ci
cp .dev.vars.example .dev.vars
npm run db:local
npm run dev
```

Then open <http://localhost:5173>. The example environment enables demo mode.

## Docs

- [Design](./docs/DESIGN.md): architecture, data, API and focus engine
- [Research](./docs/RESEARCH.md): what the Fitbit Air measures and what the evidence supports
