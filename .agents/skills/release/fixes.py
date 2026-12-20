import hashlib
import json
import re
import subprocess
import sys
from urllib.parse import unquote_to_bytes

PR_BATCH_SIZE = 20


def fingerprint_digests(body):
    links = re.findall(
        r'https://eu\.posthog\.com/project/125772/error-tracking/fingerprint/([^/?#\s<>\]"`)]+)',
        body,
    )
    return sorted({hashlib.sha256(unquote_to_bytes(token)).hexdigest() for token in links})


def read(*args):
    return subprocess.check_output(args, text=True)


def fetch_batch(batch):
    fields = "\n".join(
        f"p{i}: pullRequest(number: {number}) {{ ...fix }}"
        for i, (_, number) in enumerate(batch)
    )
    query = '''
        query { repository(owner: "spikonado", name: "sprocket") { %s } }
        fragment fix on PullRequest {
          mergeCommit { oid }
          closingIssuesReferences(first: 100) {
            pageInfo { hasNextPage }
            nodes { number stateReason repository { nameWithOwner } body }
          }
        }
    ''' % fields
    response = read("gh", "api", "graphql", "-f", f"query={query}")
    repo = json.loads(response)["data"]["repository"]
    for i, (sha, number) in enumerate(batch):
        yield sha, number, repo[f"p{i}"]


def fetch_pulls(pulls):
    for start in range(0, len(pulls), PR_BATCH_SIZE):
        yield from fetch_batch(pulls[start : start + PR_BATCH_SIZE])


def release_fixes(base, head):
    commits = read("git", "log", "--format=%H %s", "--end-of-options", f"{base}..{head}", "--")
    review = []
    pulls = []
    for line in commits.splitlines():
        sha, _, subject = line.partition(" ")
        match = re.search(r"\(#(\d+)\)$", subject)
        if match:
            pulls.append((sha, int(match[1])))
        else:
            review.append(sha)

    candidates = []
    missing = []
    for sha, number, pr in fetch_pulls(pulls):
        if not pr or not pr["mergeCommit"] or pr["mergeCommit"]["oid"] != sha:
            review.append(sha)
            continue
        issues = pr["closingIssuesReferences"]
        if issues["pageInfo"]["hasNextPage"]:
            sys.exit(f"Incomplete issue list for PR #{number}; review manually")
        completed = [
            {
                "pr": number,
                "issue": issue["number"],
                "sha256": fingerprint_digests(issue["body"]),
            }
            for issue in issues["nodes"]
            if issue["repository"]["nameWithOwner"] == "spikonado/sprocket"
            and issue["stateReason"] == "COMPLETED"
        ]
        if not completed:
            missing.append(number)
        candidates.extend(completed)
    return {
        "closed_issues": candidates,
        "prs_without_completed_issues": missing,
        "unverified_commits": review,
    }


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("Usage: python3 fixes.py PREVIOUS_TAG HEAD")
    print(json.dumps(release_fixes(*sys.argv[1:]), indent=2))
