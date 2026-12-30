// Use the same canonical representation for configuration and provider headers.
export function httpsOrigin(value) {
  return (
    typeof value === "string" &&
    value.startsWith("https://") &&
    URL.canParse(value) &&
    new URL(value).origin === value
  );
}
