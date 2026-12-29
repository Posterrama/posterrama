#!/bin/bash

# Security audit: fails when a package has a high or critical vulnerability.
# Lower ones are only counted. When the check itself cannot run, that is a failure too.

# Packages whose vulnerabilities are known and accepted, separated by spaces. Say here why.
ACCEPTED_RISKS=""

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

if ! command -v jq >/dev/null 2>&1; then
    echo -e "${RED}❌ jq is not installed, so nothing was checked${NC}"
    exit 1
fi

if [ -n "$ACCEPTED_RISKS" ]; then
    echo -e "${BLUE}Accepted risks:${NC} $ACCEPTED_RISKS"
fi

echo -e "${BLUE}🔒 Running npm audit...${NC}"
# npm audit also exits with an error when it found something, so look at the answer instead
AUDIT_OUTPUT=$(npm audit --json 2>/dev/null)

if ! echo "$AUDIT_OUTPUT" | jq -e '.vulnerabilities | type == "object"' >/dev/null 2>&1; then
    echo -e "${RED}❌ npm audit gave no answer, so nothing was checked${NC}"
    echo "$AUDIT_OUTPUT" | jq -r '.message // .error.summary // .error.code // empty' 2>/dev/null
    exit 1
fi

# The reason is a title, or the name of the package it comes in through
FOUND=$(echo "$AUDIT_OUTPUT" | jq -r --arg accepted "$ACCEPTED_RISKS" '
    ($accepted | split(" ")) as $skip |
    .vulnerabilities | to_entries[] |
    select(.value.severity == "high" or .value.severity == "critical") |
    select(.key as $name | $skip | index($name) | not) |
    "\(.key) (\(.value.severity)): " +
        ([.value.via[]? | if type == "object" then .title else "through \(.)" end] | join(", "))
') || {
    echo -e "${RED}❌ The answer of npm audit could not be read, so nothing was checked${NC}"
    exit 1
}

if [ -n "$FOUND" ]; then
    echo -e "${RED}❌ High or critical vulnerabilities found:${NC}"
    echo "$FOUND"
    exit 1
fi

TOTAL=$(echo "$AUDIT_OUTPUT" | jq '.vulnerabilities | length')
if [ "$TOTAL" -gt 0 ]; then
    echo -e "${YELLOW}⚠️ $TOTAL package(s) with a lower or accepted vulnerability, see: npm audit${NC}"
fi
echo -e "${GREEN}✅ No high or critical vulnerabilities${NC}"
