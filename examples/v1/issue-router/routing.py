def route(issue):
    text = issue.casefold()
    if any(word in text for word in ('charge', 'payment', 'refund')):
        return 'Billing'
    if any(word in text for word in ('password', 'login', 'sign in')):
        return 'Account'
    return 'Support'
