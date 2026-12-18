# Operator browser gate (PANT-2781)

Run the UI smoke and the paired browser against the built operator app and the local
`start` command with the fake phone and model. Only the operator listener is in scope.
Never use an external meeting session or enter credentials into the wizard.

- Walk from Live through Settings to review for both a skipped setup and a phone setup.
  Count presses as in the Ariadne walk, including Create. Fail above ten or on a stalled form.
- Check the call transcript, takeover, spoken line at the carrier, release, transfer and end.
- Check Chromium installability and the active worker. Run axe color-contrast on the
  signed-in routes in both themes at phone and desktop widths.
- Missing Chromium is a required skip. Keep the foundation story's optional engine
  check visible as SKIP and allow a gate to require it. Exercise both cases in scratch gates.
