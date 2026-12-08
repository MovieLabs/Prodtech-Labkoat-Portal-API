/**
 * ESLint rule `local/comment-runs`: a run of `//` comments on their own lines is at most `max` lines
 * (default 2). A section banner, a run with a `// ----` line, is exempt.
 *
 * What needs more room goes in the function's JSDoc, or in the commit message when it is history.
 */

/** @type {import('eslint').Rule.RuleModule} */
const commentRuns = {
    meta: {
        type: 'suggestion',
        schema: [{ type: 'object', properties: { max: { type: 'integer', minimum: 1 } }, additionalProperties: false }],
        messages: {
            tooLong: 'A comment is {{max}} lines at most; this one is {{lines}}. Say more in JSDoc, or in the commit message if it is history.',
        },
    },
    create(context) {
        const max = context.options[0]?.max ?? 2;
        const source = context.sourceCode;
        const ownLine = ((comment) => source.lines[comment.loc.start.line - 1].trim().startsWith('//'));
        const banner = ((comment) => /^\s*[-=─]{4,}/.test(comment.value));

        const report = ((run) => {
            if (run.length > max && !run.some(banner)) {
                context.report({ loc: run[0].loc, messageId: 'tooLong', data: { max, lines: run.length } });
            }
        });

        return {
            'Program:exit'() {
                let run = [];
                for (const comment of source.getAllComments()) {
                    if (comment.type !== 'Line' || !ownLine(comment)) {
                        report(run);
                        run = [];
                        continue;
                    }
                    if (run.length && comment.loc.start.line !== run.at(-1).loc.start.line + 1) {
                        report(run);
                        run = [];
                    }
                    run.push(comment);
                }
                report(run);
            },
        };
    },
};

export default { rules: { 'comment-runs': commentRuns } };
