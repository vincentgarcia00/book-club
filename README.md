# Book Club

## Ask the Book Club

The public site still works without membership. The assistant is disabled by default. For a local demo with synthetic books, fake member sign-in, and mocked model replies, use Node.js 22 and Yarn Classic:

```sh
yarn install --frozen-lockfile
npm --prefix backend run demo
```

Keep that terminal open. In a second terminal:

```sh
REACT_APP_BOOKCLUB_CHAT_ENABLED=true REACT_APP_BOOKCLUB_DEMO=true BROWSER=none yarn start
```

Open [http://localhost:3000/](http://localhost:3000/) and choose **Ask the Book Club → Sign in to chat**. Try the ranking starter, or open **The Glass Orchard**, select **Discuss this book**, and compare a spoiler-free overview with a full recap. No AWS credentials, real member ratings, or real sign-ins are used by this demo.

- [Deployment and cutover runbook](docs/ask-the-book-club-deployment.md)
- [AWS SAM template](backend/template.yaml)
- [Chat API contract](docs/ask-the-book-club-api.md)
- [Snapshot contract and refresh tests](backend/catalog/README.md)
- [Public Pages asset inventory](docs/ask-the-book-club-public-assets.md)
- [Local build and test results](docs/ask-the-book-club-verification.md)

From the repository root, run `node --test backend/test/*.test.mjs backend/catalog/catalog.test.mjs backend/config/configure.test.mjs scripts/test/check-pages-build.test.mjs` and `CI=true yarn test --watchAll=false --runInBand`. The runbook lists the fixture Pages builds and AWS verification steps.

This project was bootstrapped with [Create React App](https://github.com/facebook/create-react-app).

## Available Scripts

In the project directory, you can run:

### `./scripts/doTheThing.sh`

1. Builds the cache
2. Checks it into git
3. Deploys GitHub pages

### `npm run build:cache`

To rebuild the files in `/public/cache`
Runs `scripts/buildCache.js`

### `npm run deploy`

To deploy to Github Pages. Runs build and pushes `gh-pages` branch.

### `yarn start`

Runs the app in the development mode.<br />
Open [http://localhost:3000](http://localhost:3000) to view it in the browser.

The page will reload if you make edits.<br />
You will also see any lint errors in the console.

### `yarn test`

Launches the test runner in the interactive watch mode.<br />
See the section about [running tests](https://facebook.github.io/create-react-app/docs/running-tests) for more information.

### `yarn build`

Builds the app for production to the `build` folder.<br />
It correctly bundles React in production mode and optimizes the build for the best performance.

## API

The API is powered by a Google Sheet using [SheetDB](https://sheetdb.io).

### Proxy for Libby API

Added a proxy for the Libby API. See the ./lambda/openapi.yaml for the API contract to interact with the API.

#### Getting the Authorization Token

1. Go to https://libbyapp.com/
2. Sign into your libraries
3. Retrieve the authorization token from the local storage key dewey.sentry.identity
4. Then, you can use the bookId returned by the Overdrive Thunder API response and whether you want to put it on hold or loan combined with the library short name (plano / dallaslibrary / etc.) to reserve books! 
