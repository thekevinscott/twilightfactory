# Pull request

Inputs:
- the pull request (GitHub)

```mermaid
flowchart TD
    T[Tick] --> AM{Set to auto-merge?}
    AM -- no --> SAM[SET_TO_AUTOMERGE]
    AM -- yes --> MC{Has merge conflicts?}
    MC -- yes --> FL{Labeled fixing?}
    FL -- no --> FX[FIX]
    FL -- yes --> WT
    MC -- no --> WT[WAIT]
```
