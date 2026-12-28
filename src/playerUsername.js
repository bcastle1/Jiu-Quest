// Also used as an HTML pattern, which requires escaped hyphens and explicit case.
export const usernamePattern = /^[A-Za-z0-9](?!.* {2})[A-Za-z0-9_ \-]{1,22}[A-Za-z0-9_\-]$/;
export const usernameHint = 'Use 3–24 characters. Start with a letter or number. Underscores, hyphens and single spaces between words are allowed. No profanity.';
