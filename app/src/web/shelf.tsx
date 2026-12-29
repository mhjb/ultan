import { displayTitle } from "../domain/text.ts";
import type { Shelf, ShelfRun } from "../services/shelf.ts";
import { CoverSlot } from "./pages.tsx";

/** OPAC-14: one run of books. /shelf.js adds later runs to the list already on the page. */
export function ShelfBooks(props: { run: ShelfRun; current?: number }) {
  return (
    <ol
      class="shelf-books"
      tabindex={0}
      aria-label="Books in shelf order"
      data-before={props.run.before ?? undefined}
      data-after={props.run.after ?? undefined}
    >
      {props.run.books.map((book) => {
        const title = displayTitle(book.title) || book.title || "Untitled";
        const inside = (
          <>
            <CoverSlot recordId={book.id} callNumber={book.callNumber} />
            <span class="shelf-title" title={title}>{title}</span>
            <span class="call">{book.callNumber}</span>
          </>
        );
        return book.id === props.current ? (
          <li data-record={book.id} class="current" aria-current="true">
            <span class="shelf-book">{inside}</span>
          </li>
        ) : (
          <li data-record={book.id}>
            <a class="shelf-book" href={`/records/${book.id}`}>{inside}</a>
          </li>
        );
      })}
    </ol>
  );
}

export function ShelfSection(props: { shelf: Shelf }) {
  return (
    <section class="shelf" aria-labelledby="shelf-heading">
      <h2 class="label" id="shelf-heading">Nearby on the shelf</h2>
      <div class="shelf-row">
        <button type="button" class="btn secondary" data-shelf-move="before" aria-label="Back along the shelf">←</button>
        <ShelfBooks run={props.shelf} current={props.shelf.current} />
        <button type="button" class="btn secondary" data-shelf-move="after" aria-label="Further along the shelf">→</button>
      </div>
    </section>
  );
}
