# CLIENT.md: Stockroom Inventory, checked with a client

**The interview (section 1), the demo and the client's own try of the app (sections 4 and 5) are done.** This file is for what a real person says and does: a classmate playing the owner of a small grocery business. Sections 1, 4 and 5 are written from their words, never by Claude. Sections 2 and 3 were drafted from the brief before the interview, and corrected from the interview on 2026-12-05.

| | |
|---|---|
| **The client** | Zohan, a classmate, playing the owner of a small grocery shop |
| **Interview** | 2026-12-04, in person, about an hour |
| **Demo and their own try of the app** | 2026-12-05, in person, in Claude (my account, on my laptop), on the staging server, release 1.2.0 |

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

> **Written before the interview, from the bootcamp's brief for Stockroom Inventory, and corrected from the interview on 2026-12-05.** What the interview changed in the product is in `NOTES.md` ("My decisions"). The demo of that day changed nothing on this page except the "When" line, which was agreed after it: what the client asked for there, and what I decided, is in section 4.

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
  - It does not count two people's orders together, or orders of two different days: the limit is for what one person asks one supplier for on one day. *(Question 11. At the demo you said two boys' orders should count together too: section 4 says why it stays as it is.)*
  - No selling, invoices or accounts: that is Stockroom's sales assistant, a separate product.
- **What the client must do:**
  - One person signs up and is the first manager; they invite the others by email address, as staff or as managers. Each of your 3 to 4 boys uses his own email address.
  - A manager adds the suppliers (8 to 10) and the products (300 to 500) in the chat, one at a time, each product with its reorder level. This is the biggest piece of work at the start, because nothing is loaded from the Excel sheet. It can begin with the products that matter most, and the rest can follow.
  - A manager sets the approval limit (1 lac), and writes the reorder rules.
  - One opening stock count puts in what is on the shelf today.
  - For the low-stock emails: a manager turns them on in the chat ("Send me a message when a product runs low"). In this bootcamp build, which runs on the hosting's free plan, I must also add each manager's email address once, and its owner clicks a link in a mail from Cloudflare.
- **When:** Right away. You said at the demo on 2026-12-05 that you would start using it straight away. *(Agreed after the demo.)*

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

- **What I showed:** On 2026-12-05 Zohan tried the app himself, in Claude, on my laptop and in my Claude account, because he has no Claude account of his own. My account already holds the connector to the production server, and Claude takes one connector for one address, so a second connector was added for the staging server, which runs the same release (1.2.0). An account was created for him on the Stockroom page, which made a new, empty company, "Zohan's company", with him as its manager. For each step I gave him an example of what to type, and he typed every message himself. He did his five acceptance tests (section 5). After them he tried his own approval rule from the interview (question 11): with his limit set to 1 lac, he made three orders to one supplier on the same day. The third was under 1 lac by itself and took the day to PKR 124,100, so it waited for him, the app said why, and he approved it.
- **What they liked:** The way the app works.
- **What confused them:** Nothing. He said everything went the way he expected.
- **What they asked for that is not there:**
  - The message when stock is low. The email part was not working at the demo: the alert was recorded and shown in the chat, and no message reached him.
  - I asked him whether two different boys' orders to the same supplier on the same day should also count together against his limit. He said yes, they should. The app counts one person's orders only.
- **What I will change, and what I will not, and why:**
  - **The low-stock email: not now.** It needs a sending domain on my Cloudflare account, and a domain costs money every year, so I have not set one up for this bootcamp build. The alert is recorded with the stock change, and the app shows it whenever he asks what ran low. The emails are already turned on for his company, so they start once the server has a sending address.
  - **Two boys' orders counted together: no, it stays per person.** One boy's order should not be held up because another boy ordered from the same supplier that day. The order list and the audit log show who asked for what.
  - Nothing else: he found nothing confusing.

## 5. Acceptance tests

*Five tests in the client's words, from question 25. The client tries each one in the app; I only watch.*

| # | "I can ..." (their words) | What they typed | Passed or failed | Notes |
|---|---|---|---|---|
| 1 | "Integrate the app in shop." | "Show my plan." | Passed | The app was connected in Claude and he was signed up. His first message was answered on the plan's screen: Free plan, 1 of 300 units used, in his own new company. In my Claude account, on the staging server (section 4). |
| 2 | "I would add all my stock and inventory in it and my boys can logged into it." | "Add a supplier: Karachi Wholesale Mart, in Karachi. They deliver in 7 days." Then "Add a new product: Dish Soap 1L, category Household, from Karachi Wholesale Mart. One unit is a bottle and costs me 365 rupees. Reorder when 10 are left, and I usually order 40." Then "Set the currency to PKR. Orders of 1 lac or more need my approval." Then "I counted the shelf: there are 40 bottles of Dish Soap 1L." Then "Invite (an email address) as staff." Then "Who is in my company?" | Passed | One supplier and one product went in, with an opening count of 40 bottles. The app asked him first before it saved the settings, the count and the invitation. The invited person opened the link, created an account and joined, and the app then listed two members: Zohan as manager and one staff. I played the boy, with a second address of mine. He added one product, not all 300 to 500: products go in one at a time. |
| 3 | "This app would manage my stocks on daily basis." | "5 bottles of Dish Soap 1L were sold today." Then "What do I have in stock?" Then "The boys counted Dish Soap 1L today: 33 bottles." Then "What happened to Dish Soap 1L today?" | Passed | The sale was recorded and left 35. The stock table opened on screen. The count found 2 bottles missing and corrected the books to 33. The day's history listed all three movements. |
| 4 | "This app send me message if inventory is low." | "Send me a message when a product runs low." Then "24 bottles of Dish Soap 1L went out." Then "Which products ran low, and was I sent a message?" | Failed | The soap fell to 9 bottles, below its reorder level of 10. The app recorded low-stock alert #1 and showed it in the chat. No message reached him: the server has no sending address, and the app said so each time ("No, you weren't sent a message."). Claude offered a scheduled check of its own every morning; that was not tried. |
| 5 | "It would manage my supplier send quantity as well." | "Place the usual order of 40 bottles of Dish Soap 1L from Karachi Wholesale Mart." Then "Only 30 of the 40 bottles arrived. The delivery note is KWM-101." Then "What is still to come from Karachi Wholesale Mart?" | Passed | Order PO-1001, worth PKR 14,600, was approved at once, under his limit. The delivery of 30 was recorded against it, the order became part received, and the app answered that 10 bottles are still to come. |
