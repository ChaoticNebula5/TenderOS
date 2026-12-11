## This is a second pass

These sections were read once already. The user message also holds, in the block labelled `already_extracted`, the requirements already extracted from these sections, one per line, each after the label of the section it came from.

- Return only the requirements that list is missing.
- Do not return a requirement that is already on the list, even in other words.
- Return `submission_items` and `clarifications` as empty lists: this pass looks for missed requirements only.
- An empty answer is valid and expected when the list is already complete.
- Every rule above still holds: cite the exact section label, use the nine categories, judge mandatory from the text, and set confidence honestly.
