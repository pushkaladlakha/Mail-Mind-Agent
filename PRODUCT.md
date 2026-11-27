# Mail Mind

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

IIT Delhi students are the primary audience. A student checking their institute inbox between classes may have a course registration deadline, a rescheduled viva, a Hindi circular, and a bookshop promotion waiting together. They need to know which message to open first, what to do, and by when.

## Product Purpose

Mail Mind sorts campus email and extracts deadlines and action items. A student should be able to find the next required action and verify it against the original notice in the same workspace.

## Positioning

Mail Mind uses two stages suited to university mail. Urgency rules and a TF-IDF Random Forest classifier assess priority. A self-hosted Gemma 3 4B model extracts an English summary, category, deadline, and action-required flag. Priority answers “What should I read first?” The extracted fields answer “What does the sender need from me?”

## Operating Context

Students browse the Urgent, Academic, Admin, and Low Priority buckets, search their mail, and inspect the original message beside its summary. On desktop, J and K move through the queue and / opens search. On phones, students can move from a queue row into its details. Visitors can try sample emails before connecting a mailbox.

## Capabilities and Constraints

- Support English, Hindi, and Hinglish mail. Preserve the original wording alongside the English extraction.
- Keep deadlines optional. A notice can require action without giving a due date.
- When summarization fails, retain the priority result and identify the unavailable summary.
- The mailbox preview uses sample messages and telemetry. A displayed sample latency describes that example.

## Brand Commitments

Use the name **Mail Mind** and short, concrete English. Describe the student’s task in the inbox and use model terminology in the pipeline trace. The existing frontend design rules live in `agents.md`.

## Evidence on Hand

- `backend/triage_pipeline.py` and `backend/llm_client.py` define the classification flow, extraction fields, and fallback behavior.
- `frontend/src/components/TriageWorkspace.tsx` implements inbox navigation, keyboard controls, the inspector, and the pipeline trace.
- `frontend/src/components/InterfacePreview.tsx` and `frontend/src/lib/landing-samples.ts` contain sample campus notices. The Hindi workshop example pairs the original circular with its English action item.

## Product Principles

1. Give the student enough information to decide what to open next.
2. Keep the sender’s wording within reach when a date or instruction matters.
3. Distinguish a model prediction from a requirement stated in the email.

## Accessibility & Inclusion

Support keyboard navigation and a readable phone layout. Respect reduced-motion preferences on the landing page. Keep the original script available so students can check translated instructions.
