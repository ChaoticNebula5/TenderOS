import { Button } from "../components/ui/Button";
import type { HeldStillHandlers } from "../hooks/useHeldStill";
import type { NothingFound as Words, Way } from "./findWords";

// What stands in the list's place when the search leaves none: that there is
// none, what to try, and the ways out. The words are findWords.ts's, and its
// look is in ListPage.css.

interface NothingFoundProps<Chip extends string> {
  nothing: Words<Chip>;
  onWay: (way: Way<Chip>) => void;
  onClear: () => void;
  // After a press that brought this under the hand.
  held: HeldStillHandlers;
}

export function NothingFound<Chip extends string>({
  nothing,
  onWay,
  onClear,
  held,
}: NothingFoundProps<Chip>) {
  const { heading, under, way } = nothing;
  return (
    <div className="reqs__none" {...held}>
      <h2 tabIndex={-1}>{heading}</h2>
      <p>{under}</p>
      <div>
        {way !== null && (
          <Button variant="primary" onClick={() => onWay(way)}>
            {way.words}
          </Button>
        )}
        <Button onClick={onClear}>Clear the search</Button>
      </div>
    </div>
  );
}
