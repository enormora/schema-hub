import type {
    $ZodIssueInvalidStringFormat,
    $ZodIssueStringIncludes,
    $ZodIssueStringInvalidJWT,
    $ZodIssueStringInvalidRegex,
    $ZodStringFormatIssues,
    $ZodStringFormats
} from 'zod/v4/core';

type StringFormatIssue = Readonly<$ZodIssueInvalidStringFormat | $ZodStringFormatIssues>;

function isStringFormatIssue<Format extends $ZodStringFormats>(
    issue: StringFormatIssue,
    format: Format
): issue is Readonly<Extract<$ZodStringFormatIssues, { readonly format: Format; }>> {
    return issue.format === format;
}

function formatRegexValidation(issue: Readonly<$ZodIssueStringInvalidRegex>): string {
    return `string doesn’t match expected pattern ${issue.pattern}`;
}

function formatJwtValidation(issue: Readonly<$ZodIssueStringInvalidJWT>): string {
    if (issue.algorithm !== undefined) {
        return `invalid jwt (expected algorithm ${issue.algorithm})`;
    }
    return 'invalid jwt';
}

function formatIncludesValidation(issue: Readonly<$ZodIssueStringIncludes>): string {
    return `string must include "${issue.includes}"`;
}

function formatPositionalFormat(issue: StringFormatIssue): string | null {
    if (isStringFormatIssue(issue, 'starts_with')) {
        return `string must start with "${issue.prefix}"`;
    }
    if (isStringFormatIssue(issue, 'ends_with')) {
        return `string must end with "${issue.suffix}"`;
    }
    return null;
}

function formatSpecificFormat(issue: StringFormatIssue): string | null {
    if (isStringFormatIssue(issue, 'regex')) {
        return formatRegexValidation(issue);
    }
    if (isStringFormatIssue(issue, 'jwt')) {
        return formatJwtValidation(issue);
    }
    if (isStringFormatIssue(issue, 'includes')) {
        return formatIncludesValidation(issue);
    }
    return formatPositionalFormat(issue);
}

export function formatInvalidStringIssueMessage(issue: StringFormatIssue): string {
    return formatSpecificFormat(issue) ?? `invalid ${issue.format}`;
}
