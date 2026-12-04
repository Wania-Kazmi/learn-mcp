# CLIENT.md: Stockroom Inventory, checked with a client

**The interview is done (section 1); the demo and the client's own try are still to come (sections 4 and 5).** This file is for what a real person says and does: a classmate playing the owner of a small grocery business. Sections 1, 4 and 5 are written from their words, never by Claude. Sections 2 and 3 were drafted from the brief before the interview, and corrected from the interview on 2026-12-05.

| | |
|---|---|
| **The client** | Zohan, a classmate, playing the owner of a small grocery shop |
| **Interview** | 2026-12-04, in person, about an hour |
| **Demo and their own try of the app** | (day, which chat app) |

## 1. Discovery interview (30 minutes)

**How to run it.** Ask, then listen. Write down what they say in their own words, also when it goes against the design. Do not show the product yet: this is about how they work today.

### Their business (3 minutes)

1. What do you sell, and to whom?
2. About how many different products do you keep? How many suppliers?
3. Who touches the stock in a normal week, and who decides what to buy?

> Notes (Zohan's answers, as said on 2026-12-04):
>
> 1. "Household item, kitchen items, everything in mart you can count, also food item. And buyers are individuals and families mostly."
> 2. "Number of products can't name it exactly, maybe 300 to 500. Suppliers are around 8 to 10."
> 3. "Few boys help with me, 3 to 4." Zohan decides what to buy.

### How they track stock today (5 minutes)

4. Where does your stock live today: a notebook, Excel, your head, a till system?
5. Who updates it, and when? How far behind is it on a normal day?
6. How do you find out how many of something you have right now?

> Notes:
>
> 4. "Notebook and Excel sheet."
> 5. "Another specific boy update it on daily basis and it remain up to date by the end of the day."
> 6. "Check in storage room manually."

### Running out and ordering (7 minutes)

7. Tell me about the last time you ran out of something. What did it cost you?
8. How do you notice that something is getting low?
9. Do you have rules for when to reorder and how much? Are they written anywhere, or does one person know them?
10. How do you put an order together: all at once, or bit by bit as you notice things during the day?
11. Who must agree before money is spent? Is there an amount below which nobody needs to ask?
12. How do you send the order to the supplier, and how long do they take?

> Notes:
>
> 7. "It was pharmacy medicine named Epival." What it cost: "So many customer came for it but I didn't have it, so obviously I lost those customer." Why it ran out: "It was supply issue of that medicine, low supply."
> 8. "It check on Excel sheet."
> 9. "When 25% stock left we reorder it." Is the rule written down? "Not written anywhere but everyone knows this." (How much they reorder was not said.)
> 10. "Bit by bit I wrote it in book and then tell it after 2 or 3 days to supplier."
> 11. "Yes, below 1 lac nobody ask." At 1 lac or more: "Yes, Zohan says yes." Asked about one of the boys making three small orders to the same supplier on the same day, each under 1 lac but together more: "No, collective order below 1 lac." Asked again, to be sure: "Yes, 3 order together below 1 lac." So together they must stay below 1 lac, and above it they need Zohan's yes.
> 12. "WhatsApp." The goods arrive "5 to 10 days" after.

### Deliveries and counting (5 minutes)

13. What happens when goods arrive? Who checks them against what was ordered?
14. What do you do when a supplier sends less than you ordered?
15. How often do you count your stock? How many lines is a count, and where do you write it?
16. When the count and the record disagree, what happens?

> Notes:
>
> 13. "Boys."
> 14. "He asked me before sending less quantity and I approved it, then he send."
> 15. "Stock count on daily basis by boys and one update in Excel sheet." Every product, or only some? "They only check which are indicated as low in stock."
> 16. "Sort out the problem."

### People and trust (3 minutes)

17. Who should see what things cost? Who may change a quantity?
18. Has stock ever gone missing? How did you find out?

> Notes:
>
> 17. Zohan first asked "You mean profit?", and was told it meant the buying price, what he pays the supplier. "Yes, boys can see the buying prices." Who may change a quantity: "The boy who see the notebook and Excel sheet." Who may change a buying price: "Only I can change the buying price."
> 18. "Never happened because we put label on stock."

### Checking the design (5 minutes)

These check what the first version keeps and what it leaves out.

19. Do your suppliers give you written terms or price lists? How often do you look something up in them?
20. After you order, who chases the supplier? Would a reminder help, and where would you want to get it?
21. Do you want to be told when something runs low, or is it enough to see it when you ask?
22. How do your staff sign in to things at work today?
23. How do you pay for tools and software today? Would you sign up and pay by card yourself, or expect an invoice?
24. What would it be worth to you each month never to run out of your ten best sellers?

> Notes:
>
> 19. "Yes, with every order there is proper receipt and pay order." Does he go back to them later? "Yes, when product arrive we first check that everything is ok and according to receipt. Once everything is ok then we keep it into our storage and stock."
> 20. "WhatsApp, and my boys or I gave the reminder, anyone of us."
> 21. "It would be great if it send me message." Where? "WhatsApp."
> 22. First: "Excel sheet." Asked again, whether each boy has his own email and could sign in with it: "Each one has own email and it is Google Drive Excel sheet, so I add them in that."
> 23. "Card work best."
> 24. "It would save us a lot of customer." Asked for a number: "Not using any app, but $100 would be fine."

### Their words for success (2 minutes)

25. If this worked, what five things would you want to do with it in the first week? Say each one as "I can ...".

> Notes (these become the acceptance tests in section 5). Zohan's five, as said:
>
> 1. "Integrate the app in shop."
> 2. "I would add all my stock and inventory in it and my boys can logged into it."
> 3. "This app would manage my stocks on daily basis."
> 4. "This app send me message if inventory is low."
> 5. "It would manage my supplier send quantity as well."

## 2. Proposal (one page)

> **Written before the interview, from the bootcamp's brief for Stockroom Inventory, and corrected from the interview on 2026-12-05.** What the interview changed in the product is in `NOTES.md` ("My decisions"). The demo may still change this page (section 4).

- **The problem, in the client's words:**
  - The stock lives in a "notebook and Excel sheet", which one boy brings up to date "by the end of the day". To know what is there right now, somebody must "check in storage room manually". *(Questions 4 to 6.)*
  - The rule for reordering, "when 25% stock left we reorder it", is "not written anywhere but everyone knows this". *(Question 9.)*
  - An order is put together "bit by bit" in a book, and told to the supplier "after 2 or 3 days", on WhatsApp. The goods come "5 to 10 days" later. *(Questions 10 and 12.)*
  - When something runs out, customers leave: "So many customer came for it but I didn't have it, so obviously I lost those customer." That time the supplier was short, which no app can change. What this one does is make sure nothing runs out only because nobody noticed. *(Question 7.)*
  - Money: "below 1 lac nobody ask", and at 1 lac or more "Zohan says yes". Three small orders to one supplier on one day count together: "3 order together below 1 lac". *(Question 11.)*
- **What the first version does (scope):**
  - Your people ask Claude or ChatGPT about the stockroom in plain words, and the answer comes as a table, a form or a small dashboard in the chat.
  - **Stock:** what is on hand, what is low, what is on order, and the history of every product, without a walk to the storage room.
  - **Recording:** goods going out, a correction with its reason, a stock count, and a delivery against its purchase order. A count takes only the products that were counted, so your boys' daily count of the low ones fits. A delivery says what arrived of each product: when a supplier sends less, the order shows what is still to come. Nothing recorded can be deleted or changed later: a mistake is corrected by a new entry, so the history stays honest. *(Questions 13 to 15, and your acceptance test 5.)*
  - **Purchase orders:** made in one go, from a form, or built bit by bit as a draft, the way you write them in your book today. An order worth your limit or more waits for a manager; a smaller one goes through at once. One person's orders to one supplier on one day count together against the limit, as you said: three small orders cannot get past it, and neither can an order that is dated back. *(Questions 10 and 11.)*
  - **Your own rules:** your reorder rules, your words for stock and your sign-off steps, which the assistant follows in the weekly reorder review. Your rule, "when 25% stock left we reorder it", is written down there once. What the app measures against is each product's reorder level, a number of units: a manager sets it to a quarter of what you usually keep of that product. *(Question 9.)*
  - **People:** staff and managers. Staff record and ask; managers approve, keep the products and suppliers, and see who did what. Your boys can see buying prices, and only a manager can change one. *(Question 17.)*
  - **Low-stock alerts:** when goods going out, a correction or a count takes a product down to its reorder level or below, the app records it, and emails every manager, once a manager has turned the emails on. In the chat, anybody can ask what ran low lately. *(You asked to be sent a message: question 21, and your acceptance test 4.)*
- **What it does not do (out of scope), and why:**
  - It does not send the order to the supplier: you send it on WhatsApp, as you do today. *(Question 12.)*
  - It does not read a supplier's receipt, pay order, price list or contract: your boys check the goods against the receipt as they do today, and record what arrived. A supplier's terms are a few fields you type once. *(Question 19.)*
  - It does not send WhatsApp messages. You asked for WhatsApp, and the alert comes by email instead: a WhatsApp message that an app starts needs a business account with Meta, an approved message template and a fee for each message. That can come later, if email is not enough. *(Question 21.)*
  - It does not tell you when an order is late, and it does not remind a supplier: you see what is still to come when you ask, and you or your boys remind the supplier as you do today. *(Question 20.)*
  - It does not load your products or a count from the Excel sheet: products are added in the chat, one at a time, and a count is up to 100 products at a time, typed or pasted into the chat. *(Questions 2 and 15.)*
  - No sign-in with Google, or through a company's own identity provider: each of your boys signs up with his own email address and a password. *(Question 22.)*
  - It does not count two people's orders together, or orders of two different days: the limit is for what one person asks one supplier for on one day. *(Question 11.)*
  - No selling, invoices or accounts: that is Stockroom's sales assistant, a separate product.
- **What the client must do:**
  - One person signs up and is the first manager; they invite the others by email address, as staff or as managers. Each of your 3 to 4 boys uses his own email address.
  - A manager adds the suppliers (8 to 10) and the products (300 to 500) in the chat, one at a time, each product with its reorder level. This is the biggest piece of work at the start, because nothing is loaded from the Excel sheet. It can begin with the products that matter most, and the rest can follow.
  - A manager sets the approval limit (1 lac), and writes the reorder rules.
  - One opening stock count puts in what is on the shelf today.
  - For the low-stock emails: a manager turns them on in the chat ("Send me a message when a product runs low"). In this bootcamp build, which runs on the hosting's free plan, I must also add each manager's email address once, and its owner clicks a link in a mail from Cloudflare.
- **When:** *(agree after the demo)*

## 3. Price

> **Checked against the interview on 2026-12-05.** You said that never running out of your ten best sellers would be worth about $100 a month to you ("$100 would be fine", question 24). The prices stay as they were: your shop fits Pro, at $29. The costs behind the prices are worked out in `NOTES.md` ("The price").

| Plan | Price a month | For | What it costs to run |
|---|---|---|---|
| Free | $0 | Trying it: 300 units a month, about ten questions or entries a working day | Inside the hosting's free allowances |
| Pro | $29 | One shop or one stockroom team: 5,000 units a month | A few cents of usage. One Pro customer covers the fixed hosting (about $20 a month for all customers together) |
| Team | $99 | A distributor with several teams: 25,000 units a month | A few cents of usage. Stripe keeps 2.9% + 30¢ of each card payment, on any plan |

- A **unit** is one question or one entry. A dashboard counts as 8, the reorder form as 2.
- Every plan has every tool and screen. The plans differ only in how much they are used.
- **For your shop:** you and your 3 to 4 boys, at about twenty questions or entries each a day, use some 3,000 units a month. That is inside Pro.
- When a month's units run out, looking and asking stop until the next month or an upgrade. **Recording what happened never stops**: a delivery, goods out and a stock count are always taken, so your stock stays true.
- Low-stock emails are part of every plan, and add nothing to its price.
- You pay by card on Stripe's page, which you said works best for you (question 23), and can change or cancel there yourself. *(This bootcamp build is in Stripe's test mode: no real money moves.)*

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
| 1 | "Integrate the app in shop." | | | |
| 2 | "I would add all my stock and inventory in it and my boys can logged into it." | | | |
| 3 | "This app would manage my stocks on daily basis." | | | |
| 4 | "This app send me message if inventory is low." | | | |
| 5 | "It would manage my supplier send quantity as well." | | | |
