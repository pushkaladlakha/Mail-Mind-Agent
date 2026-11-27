## Frontend Design Rules (Mail Mind)
- Aesthetic: Classy, quiet, editorial minimalism (inspired by Stripe Press, Notion, and Dieter Rams).
- Palette: Warm off-white canvas (`#FAFAF8`), pure white elevated panels (`#FFFFFF`), `1px` hairline borders (`#E6E5E0`), primary ink (`#141413`), muted secondary ink (`#6B6A65`). No pure `#000000` blocks, no purple/blue gradients, no glassmorphism, no glowing shadows.
- Typography: Editorial serif (`Instrument Serif` or `Newsreader`) for hero/section headlines; clean sans (`Inter` or `Geist`) for UI copy; monospace (`JetBrains Mono`) strictly for model metrics and latencies.
- Restraint: Never use sparkle emojis, "AI-Powered" pill badges, floating decorative blobs, or generic 3-column icon cards. Let whitespace, alignment, and typography carry the hierarchy.
- Scope: Frontend styling and layout changes only. Do not alter backend API routes or ML pipeline logic.