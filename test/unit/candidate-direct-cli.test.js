const assert = require('node:assert/strict');
const {internalCheck} = require('../../scripts/candidate-train/direct-cli');
const {VERIFIER_APP_ID} = require('../../scripts/candidate-train/verdict');

const tests = [
    {
        name: 'direct CLI links only the latest trusted check on the exact source SHA',
        fn() {
            const sha = 'a'.repeat(40);
            const run = {
                name: 'Internal check',
                head_sha: sha,
                app: {id: VERIFIER_APP_ID},
            };
            const expected = {...run, id: 2, conclusion: 'action_required'};
            assert.equal(
                internalCheck(
                    {
                        check_runs: [
                            {...run, id: 1, conclusion: 'success'},
                            expected,
                            {...run, id: 3, app: {id: 1}},
                            {...run, id: 4, name: 'Internal check (manual)'},
                            {...run, id: 5, head_sha: 'b'.repeat(40)},
                        ],
                    },
                    sha,
                ),
                expected,
            );
        },
    },
];
module.exports = {tests};
