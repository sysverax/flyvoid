import { describe, expect, it } from "@jest/globals";
import {
  agedShapeKey,
  shapeKey,
  withChildAges,
} from "../../src/cancelled-flights/hotel-allocation.planner";

describe("child ages in room splits", () => {
  it("gives the booking's ages to the room with the child", () => {
    const rooms = withChildAges([{ adults: 1, children: 1 }], [7]);
    expect(rooms).toEqual([{ adults: 1, children: 1, childrenAges: [7] }]);
  });

  it("hands the ages out in room order across rooms", () => {
    const rooms = withChildAges(
      [
        { adults: 2, children: 2 },
        { adults: 2, children: 1 },
        { adults: 1, children: 0 },
      ],
      [3, 9, 12],
    );
    expect(rooms).toEqual([
      { adults: 2, children: 2, childrenAges: [3, 9] },
      { adults: 2, children: 1, childrenAges: [12] },
      { adults: 1, children: 0 },
    ]);
  });

  it("leaves the rooms without ages when the booking has none (older bookings)", () => {
    expect(withChildAges([{ adults: 1, children: 1 }], [])).toEqual([
      { adults: 1, children: 1 },
    ]);
    expect(withChildAges([{ adults: 1, children: 1 }], undefined)).toEqual([
      { adults: 1, children: 1 },
    ]);
  });

  it("leaves the rooms without ages when they do not add up to the children", () => {
    expect(withChildAges([{ adults: 2, children: 2 }], [7])).toEqual([
      { adults: 2, children: 2 },
    ]);
  });

  it("does not change its input", () => {
    const input = [{ adults: 1, children: 1 }];
    withChildAges(input, [7]);
    expect(input).toEqual([{ adults: 1, children: 1 }]);
  });

  it("tells rooms apart by children's ages, but shapeKey stays age-blind", () => {
    const sevenYearOld = { adults: 1, children: 1, childrenAges: [7] };
    const sixYearOld = { adults: 1, children: 1, childrenAges: [6] };
    expect(agedShapeKey(sevenYearOld)).not.toBe(agedShapeKey(sixYearOld));
    expect(agedShapeKey({ adults: 1, children: 1 })).toBe("1_1");
    expect(agedShapeKey({ adults: 2, children: 2, childrenAges: [9, 3] })).toBe("2_2:3-9");
    expect(shapeKey(sevenYearOld)).toBe(shapeKey(sixYearOld));
  });
});
