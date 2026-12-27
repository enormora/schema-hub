import type {
    $ZodIssue,
    $ZodIssueCustom
} from 'zod/v4/core';
import { issueSpecificFormatters } from './issue-specific/issue-specific-formatters.ts';
import { formatPath, isNonEmptyPath } from './path.ts';

const {
    formatInvalidElementIssueMessage,
    formatInvalidKeyIssueMessage,
    formatInvalidStringIssueMessage,
    formatInvalidTypeIssueMessage,
    formatInvalidUnionIssueMessage,
    formatInvalidValueIssueMessage,
    formatNotMultipleOfIssueMessage,
    formatTooBigIssueMessage,
    formatTooSmallIssueMessage,
    formatUnrecognizedKeysIssueMessage
} = issueSpecificFormatters;

type IssueByCode = { readonly [Issue in $ZodIssue as Issue['code']]: Issue; };
type ZodIssueCode = keyof IssueByCode;

type FormatNestedIssue = (issue: $ZodIssue, input: unknown) => string;

type FormatterForCode<Code extends ZodIssueCode> = (
    issue: IssueByCode[Code],
    input: unknown,
    formatNestedIssue: FormatNestedIssue
) => string;

type FormatterMap = {
    readonly [Key in ZodIssueCode]: FormatterForCode<Key>;
};

// Codes whose formatters handle their own "at <path>:" prefix because they
// either render a multi-issue block (invalid_union) or delegate to child
// formatters whose absolute paths would otherwise be doubled (invalid_key,
// invalid_element).
const selfPrefixingCodes: ReadonlySet<ZodIssueCode> = new Set([ 'invalid_union', 'invalid_key', 'invalid_element' ]);

function formatCustom(issue: $ZodIssueCustom): string {
    if (issue.message.length > 0) {
        return issue.message;
    }
    return 'invalid input';
}

const issueCodeToFormatterMap: FormatterMap = {
    invalid_type: formatInvalidTypeIssueMessage,
    invalid_value: formatInvalidValueIssueMessage,
    unrecognized_keys: formatUnrecognizedKeysIssueMessage,
    too_big: formatTooBigIssueMessage,
    too_small: formatTooSmallIssueMessage,
    not_multiple_of: formatNotMultipleOfIssueMessage,
    invalid_format: formatInvalidStringIssueMessage,
    invalid_union: formatInvalidUnionIssueMessage,
    custom: formatCustom,
    invalid_key: formatInvalidKeyIssueMessage,
    invalid_element: formatInvalidElementIssueMessage
};

function formatIssueMessage<Code extends ZodIssueCode>(
    issue: IssueByCode[Code] & { readonly code: Code; },
    input: unknown,
    formatNestedIssue: FormatNestedIssue
): string {
    return issueCodeToFormatterMap[issue.code](issue, input, formatNestedIssue);
}

export function formatIssue(issue: $ZodIssue, input: unknown): string {
    const { path, code } = issue;
    const message = formatIssueMessage(issue, input, formatIssue);

    if (selfPrefixingCodes.has(code)) {
        return message;
    }

    if (isNonEmptyPath(path)) {
        const formattedPath = formatPath(path);
        return `at ${formattedPath}: ${message}`;
    }

    return message;
}
