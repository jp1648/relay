function schema(field, list = false) {
  const type = list ? {type:'array',items:{type:'string'}} : {type:'string'}
  return {type:'object',properties:{[field]:type},required:[field],additionalProperties:false}
}

function template(title, description, instructions, field, sample, output) {
  return { title, definition:{
    slug:title.toLowerCase().replaceAll(' ','-'), description, instructions,
    input_schema:schema(field, Array.isArray(sample)),output_schema:schema(output),
    example:{[field]:sample}, visibility:'unlisted'
  }}
}

export const examples = [
  template('Release notes','Turn a list of changes into one short release note.',
    'Write a concise release note in active voice starting with We. Preserve the verb of each change. Example: We added a calendar and fixed a crash during login. Never describe a new feature as a fix. Only use the supplied facts.',
    'changes',['Added CSV export','Fixed duplicate rows'],'summary'),
  template('Issue triage','Route an incoming support request to the right team.',
    'Classify this issue. Return exactly one of Billing, Technical, Account, Other. Incorrect charges go to Billing, sign-in problems to Account.',
    'issue','I was charged twice for the same subscription.','team'),
  template('Action items','Extract specific next steps from meeting notes.',
    'List only agreed actions, including their owners and deadlines if known. Use one line per task. Never invent details.',
    'notes','Mina will send the mockups by Tuesday. Jo will check contrast. We discussed summer plans.','tasks'),
  template('Tone editor','Rewrite a message in a warm, professional tone.',
    'Rewrite the message politely, preserving the original request and timing. Return only the revised message.',
    'message','Where is the estimate? Send it today.','rewrite'),
  template('Headline writer','Condense a story into a short factual headline.',
    'Write an accurate news headline in eight words or fewer. Keep important names. No quotes or commentary.',
    'story','The Eastside library will open a new reading garden in June.','headline')
]
