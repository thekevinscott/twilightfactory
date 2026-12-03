# Pull request

Inputs:
- the pull request (GitHub)

```mermaid
flowchart TD
    T[Tick] --> AM{Set to auto-merge?}
    AM -- no --> SAM[SET_TO_AUTOMERGE]
    AM -- yes --> MC{Has merge conflicts?}
    MC -- yes --> FX[FIX]
    MC -- no --> WT[WAIT]
```
