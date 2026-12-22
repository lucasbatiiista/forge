/* the smallest requirements Forge accepts */
export const PRD = `# The month

## 1. Contexto e problema

Added up by hand today.

## 2. Users

Me, once a month.

## 3. Goals

Less than a minute.

## 4. Requirements

- **R1 · See the month.** The month's transactions, as said in R9.
  - **C1** · It shows.
  - **C2** · A month with none says so.

## 5. Out of scope

Printing.

## 6. Constraints

None.

## 7. Assumptions

- **A1** · In one currency.
`;

/* the smallest Spec for them */
export const SPEC = `# The month

## 1. Approach

Made from version 1 of the requirements. One more page.

## 2. What was found

Pages are in one folder (origin).

## 3. Parts affected

The page.

## 4. Data and contracts

None.

## 5. Dependencies

Nothing new.

## 6. Where it is tested

- **C1** · On the page.
- **C2** · On the page, with an empty month.

## 7. Alternatives and risks

None.

## 8. Choices made by the agent

- **D1 · Where.** A page of its own, since the home is full.
`;

export const UNITS = [
  { key: "base", title: "Prepare the page", description: "The page opens", criteria: [], repos: [], depends_on: [] },
  { key: "month", title: "See it", description: "It shows", criteria: ["C1", "C2"], repos: [], depends_on: ["base"] },
];
