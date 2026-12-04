# CLIENT.md: Stockroom Inventory, checked with a client

**Not filled in yet.** This file is for what a real person says and does: a classmate playing the owner of a small grocery business. Sections 1, 4 and 5 are written from their words, never by Claude. Sections 2 and 3 hold a draft from the brief, to be corrected from what the interview finds.

| | |
|---|---|
| **The client** | (name, and the business they play: what it sells, how many people) |
| **Interview** | (day, how long, in person or on a call) |
| **Demo and their own try of the app** | (day, which chat app) |

## 1. Discovery interview (30 minutes)

**How to run it.** Ask, then listen. Write down what they say in their own words, also when it goes against the design. Do not show the product yet: this is about how they work today.

### Their business (3 minutes)

1. What do you sell, and to whom?
2. About how many different products do you keep? How many suppliers?
3. Who touches the stock in a normal week, and who decides what to buy?

> Notes:

### How they track stock today (5 minutes)

4. Where does your stock live today: a notebook, Excel, your head, a till system?
5. Who updates it, and when? How far behind is it on a normal day?
6. How do you find out how many of something you have right now?

> Notes:

### Running out and ordering (7 minutes)

7. Tell me about the last time you ran out of something. What did it cost you?
8. How do you notice that something is getting low?
9. Do you have rules for when to reorder and how much? Are they written anywhere, or does one person know them?
10. How do you put an order together: all at once, or bit by bit as you notice things during the day?
11. Who must agree before money is spent? Is there an amount below which nobody needs to ask?
12. How do you send the order to the supplier, and how long do they take?

> Notes:

### Deliveries and counting (5 minutes)

13. What happens when goods arrive? Who checks them against what was ordered?
14. What do you do when a supplier sends less than you ordered?
15. How often do you count your stock? How many lines is a count, and where do you write it?
16. When the count and the record disagree, what happens?

> Notes:

### People and trust (3 minutes)

17. Who should see what things cost? Who may change a quantity?
18. Has stock ever gone missing? How did you find out?

> Notes:

### Checking the design (5 minutes)

These check what the first version keeps and what it leaves out.

19. Do your suppliers give you written terms or price lists? How often do you look something up in them?
20. After you order, who chases the supplier? Would a reminder help, and where would you want to get it?
21. Do you want to be told when something runs low, or is it enough to see it when you ask?
22. How do your staff sign in to things at work today?
23. How do you pay for tools and software today? Would you sign up and pay by card yourself, or expect an invoice?
24. What would it be worth to you each month never to run out of your ten best sellers?

> Notes:

### Their words for success (2 minutes)

25. If this worked, what five things would you want to do with it in the first week? Say each one as "I can ...".

> Notes (these become the acceptance tests in section 5):

## 2. Proposal (one page)

> **A draft, written before the interview, from the bootcamp's brief for Stockroom Inventory.** After the interview: correct every line the client's answers change, say in `NOTES.md` what changed, and remove this note.

- **The problem, in the client's words:** *(from the interview: questions 4 to 12)*
- **What the first version does (scope):**
  - Your people ask Claude or ChatGPT about the stockroom in plain words, and the answer comes as a table, a form or a small dashboard in the chat.
  - **Stock:** what is on hand, what is low, what is on order, and the history of every product.
  - **Recording:** goods going out, a correction with its reason, a stock count, and a delivery against its purchase order. Nothing recorded can be deleted or changed later: a mistake is corrected by a new entry, so the history stays honest.
  - **Purchase orders:** made in one go, from a form, or built bit by bit as a draft. An order worth your limit or more waits for a manager; a smaller one goes through at once.
  - **Your own rules:** your reorder rules, your words for stock and your sign-off steps, which the assistant follows in the weekly reorder review.
  - **People:** staff and managers. Staff record and ask; managers approve, keep the products and suppliers, and see who did what.
- **What it does not do (out of scope), and why:**
  - It does not send the order to the supplier: you send it as you do today. *(Question 12 checks this.)*
  - It does not read supplier price lists or contracts: a supplier's terms are a few fields you type once. *(Question 19.)*
  - It does not remind or chase: you see what is low and what is late when you ask. *(Questions 20 and 21.)*
  - It does not load a count from a file: a count is up to 100 products at a time, typed or pasted into the chat. *(Question 15.)*
  - No sign-in through a company's own identity provider: people sign in with email and a password. *(Question 22.)*
  - No selling, invoices or accounts: that is Stockroom's sales assistant, a separate product.
- **What the client must do:**
  - One person signs up and is the first manager; they invite the others by email address, as staff or as managers.
  - A manager adds the suppliers and the products (in the chat, one at a time), sets the approval limit, and writes the reorder rules.
  - One opening stock count puts in what is on the shelf today.
- **When:** *(agree after the demo)*

## 3. Price

> **A draft too.** Question 24 asks what this is worth to the client; adjust after it. The costs behind the prices are worked out in `NOTES.md`.

| Plan | Price a month | For | What it costs to run |
|---|---|---|---|
| Free | $0 | Trying it: 300 units a month, about ten questions or entries a working day | Inside the hosting's free allowances |
| Pro | $29 | One shop or one stockroom team: 5,000 units a month | A few cents of usage. One Pro customer covers the fixed hosting (about $20 a month for all customers together) |
| Team | $99 | A distributor with several teams: 25,000 units a month | A few cents of usage. Stripe keeps 2.9% + 30¢ of each card payment, on any plan |

- A **unit** is one question or one entry. A dashboard counts as 8, the reorder form as 2.
- Every plan has every tool and screen. The plans differ only in how much they are used.
- When a month's units run out, looking and asking stop until the next month or an upgrade. **Recording what happened never stops**: a delivery, goods out and a stock count are always taken, so your stock stays true.
- You pay by card on Stripe's page, and can change or cancel there yourself. *(This bootcamp build is in Stripe's test mode: no real money moves.)*

## 4. Demo notes and feedback

*Written during and after the live demo, in the client's words.*

- **What I showed:**
- **What they liked:**
- **What confused them:**
- **What they asked for that is not there:**
- **What I will change, and what I will not, and why:**

## 5. Acceptance tests

*Five tests in the client's words, from question 25. The client tries each one in the app; I only watch.*

| # | "I can ..." (their words) | What they typed | Passed or failed | Notes |
|---|---|---|---|---|
| 1 | | | | |
| 2 | | | | |
| 3 | | | | |
| 4 | | | | |
| 5 | | | | |
