# Study Desk design contract
Purpose: calm reading and active recall, not an analytics wall. Primary job: add material and answer one approachable question.
Warm-paper light theme (#f7f7f2), ink (#222a28), cobalt action (#315be8), muted sage progress. Dark theme charcoal (#141a19), cream text. No gradient hero, stock art, fake metrics or copied Turbo assets. System fonts, 18px study text, narrow reading measure and generous whitespace.
Desktop: persistent 232px sidebar, concise header, central task panel. Mobile: collapsed navigation, 44px minimum touch targets, safe-area spacing, no horizontal overflow, one question/flashcard focused at once. Onboarding is one question per screen with skip for optional information.
All real states: no material, processing with actual stage/progress, needs OCR review, generation disabled/error/cancelled, no questions possible, saved/locked/deleted, export/import invalid, storage quota.
Transitions 120–180ms opacity/transform only and honor reduced motion. Semantic buttons, labels, keyboard navigation and visible focus. Every displayed metric must derive from stored real events. State lightweight/non-AI versus model-generated visibly.
