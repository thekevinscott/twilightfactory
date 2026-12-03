# Pull request

Inputs:
- the pull request (GitHub)

```mermaid
flowchart TD
    T[Tick] --> AM{Set to auto-merge?}
    AM -- no --> SAM[SET_TO_AUTOMERGE]
    AM -- yes --> TBD[TBD]
```
