---
name: icelandic-law
description: Answer any question about Icelandic law (tax, pensions, benefits, housing, rent, debt, companies, family, inheritance, criminal, administrative, consumer, employment and every other area) from the official Althingi law collection in this repository, with citations to the exact law and article. Use whenever the user asks whether something is legal in Iceland, what the rules are, or how to work within them.
---

# Answering Icelandic legal questions

The full Icelandic statute collection (Althingi, "Íslensk lög 1. október 2026, útgáfa 158a") is in `lagasafn/` at the repository root.

1. **Find the law.** Start with `lagasafn/guides/` (English, one file per Althingi chapter, with article citations). Use `lagasafn/INDEX.md` to locate laws by chapter and title. Grep the guides and `lagasafn/text/` with Icelandic and English keywords (e.g. `grep -ril "leigusamning" lagasafn/text`).
2. **Read the actual article** in `lagasafn/text/<year><number>.md` (e.g. `2003090.md` = lög nr. 90/2003). Don't load large files whole: grep for `^N\. gr\.` and read the relevant lines. Footnotes and amendment notes show recent changes.
3. **Answer** in plain English:
   - The direct answer: legal / not legal / depends, and on what.
   - The rule, with citations: Act number/year, article and paragraph, the Icelandic term in italics, and a short quote of the key Icelandic wording.
   - How to work within it: practical options, deadlines, who to contact (e.g. Skatturinn, Sýslumaður, TR, HMS, Kærunefnd húsamála, Umboðsmaður skuldara).
   - Links to the files used, e.g. `lagasafn/text/1994036.md`.
4. **Be honest about limits:**
   - Amounts set yearly by regulation (*reglugerð*) or budget, and Central Bank rules, are not in the collection. Say so and point to skatturinn.is, island.is, tr.is or reglugerd.is.
   - Laws passed after 1 Oct 2026 are not included. Check althingi.is for later changes.
   - Court practice and agency rulings can change how a rule applies; the text alone may not settle it.
   - This is general information, not legal advice. For anything with real stakes, recommend a lawyer (*lögmaður*); Lögmannavaktin and Orator offer free basic advice.
5. `lagasafn/repealed/` holds repealed laws. Use them only for history, and never present them as current law.
