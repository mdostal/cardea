-- PANT-3628: the company question is optional in the standard three questions, because somebody who calls for
-- themselves has no company. Setup stored the standard questions with every receptionist, so the ones still exactly
-- as shipped follow; questions a person changed stay as they are.
update settings
set document = json_set(document, '$.response_rules.screening.questions[1].required', json('false'))
where json_extract(document, '$.response_rules.screening.questions') =
  '[{"id":"name","ask":"May I have your name?","required":true},{"id":"company","ask":"Which company are you calling from?","required":true},{"id":"reason","ask":"What is the call about?","required":true}]';
