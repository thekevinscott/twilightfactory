// A nested script shares its parent's boundary caches, allocated on first use.
export function createSubstitutionContext(parent) {
    const boundaries = parent === undefined ? undefined : substitutionBoundaries(parent);
    const failures = parent === undefined ? undefined : substitutionFailures(parent);
    return { boundaries, failures, wordParts: undefined, embeddedParts: undefined, arrayParts: undefined };
}
export function substitutionBoundaries(context) {
    return context.boundaries ?? (context.boundaries = new Map());
}
export function substitutionFailures(context) {
    return context.failures ?? (context.failures = new Map());
}
