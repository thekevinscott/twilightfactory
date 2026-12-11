// What Kevin types in the pane: `80` or `true` keep their type, anything that isn't JSON is text.
export const parseValue = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};
