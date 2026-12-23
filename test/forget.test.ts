import { expect, it } from "vitest";
import { myBounties } from "../client/src/bounties";
import { forgetPlayer } from "../client/src/forget";
import type { BountyBoard } from "../shared/bounties";

it("the next player never sees the last one's bounties", () => {
  myBounties.board = { maps: 3 } as BountyBoard;
  forgetPlayer();
  expect(myBounties.board).toBeNull();
});
