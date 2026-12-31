// Where the list will be, while TenderOS works on it and there is none to show:
// four ruled lines and nothing on them (ListPage.css). The title says what goes on,
// so a screen reader hears nothing of it.
export function ListToCome() {
  return (
    <div className="reqs__wait" aria-hidden="true">
      <div />
      <div />
      <div />
    </div>
  );
}
