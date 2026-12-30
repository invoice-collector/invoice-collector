[![Join Invoice-Collector on Discord](https://img.shields.io/badge/Discord-Invoice--Collector-2e8555.svg?style=flat-square&logo=discord&logoColor=white)](https://discord.gg/dMXTdpxMqY)

<p align="center">
  <img width="100%" src="https://github.com/invoice-collector/invoice-collector/raw/master/images/preview/preview.svg" />
</p>

# Invoice Collector

Invoice Collector is a source-available Docker image, free for personal and internal use, designed to retrieve invoices and receipts from suppliers. It seamlessly connects to customer portals, APIs, and email inboxes to automatically gather invoices.

<p align="center">
  <a href="https://app.invoice-collector.com/login" target="_blank">
    <img height="35px" src="https://img.shields.io/badge/Login-2e8555?style=for-the-badge" />
  </a>
  <a href="https://app.invoice-collector.com/signup" target="_blank">
    <img height="35px" src="https://img.shields.io/badge/Sign%20Up%20for%20free-ebedf0?style=for-the-badge" />
  </a>
</p>

## Prerequisits
- [Install docker engine](https://docs.docker.com/engine/install/)

## Installation

Use the [docker-compose.yml](https://github.com/invoice-collector/invoice-collector/blob/master/docker-compose.yml) file to build and run a container.

1. Download the `docker-compose.yml` file from Github repo.

```bash
curl https://raw.githubusercontent.com/invoice-collector/invoice-collector/refs/heads/master/docker-compose.yml >> docker-compose.yml
```

2. Edit the `docker-compose.yml` and set the values for the env variables.

3. Build and run the container

```bash
sudo docker compose up -d
```

<!-- ## Usage -->
## Contribution

There are two ways you can contribute to Invoice-Collector:
- [Open a new issue to report a bug or request a new feature](https://github.com/invoice-collector/invoice-collector/issues/new/choose)
- Create a new collector for the benefit of all

Before contributing, please read [CONTRIBUTING.md](CONTRIBUTING.md) to understand the contribution terms.

## Developers

[Full documentation available on the website.](https://invoice-collector.com/docs/)

Here is how to configure the project on your local machine.

- Clone the repo
- Install Google Chrome
- Create a `.env` file with [all the required variables](https://invoice-collector.com/docs/developers/environment-variables)

**Run a manual test**
```bash
npm run test.manual
# Or
npm run test.manual <collector_id>
# Or
npm run test.manual <collector_id> <first_param>
# Or
npm run test.manual <collector_id> <first_param> <second_param> ...
```

**Run a automatic test**
```bash
npm run test.auto <collector_id>
```

**Run on your local machine**

```bash
npm run start
```

**Run the debug container**
```bash
docker-compose -f docker-compose-debug.yml up --build
```

You can then use the postman collection (_available soon_) to query the dev environment.

## License

Invoice Collector is **source-available**, not open source. The source code is publicly visible on GitHub, but it is released under a custom proprietary license (see [LICENSE](LICENSE)).

In short:

- ✅ **Free for personal and internal use** — you can use, evaluate, and test the software within your organization or for personal projects.
- ❌ **No commercial use** — you may not sell, license, or monetize the software or its derivatives.
- ❌ **No redistribution outside GitHub** — you may not distribute or share copies of the software (modified or otherwise) outside of the GitHub platform. Forks are permitted on GitHub for the purpose of submitting pull requests.
- ⚠️ **Revocable** — the license may be terminated upon breach of its terms.

For the full legal terms, see the [LICENSE](LICENSE) file. For contribution terms, see [CONTRIBUTING.md](CONTRIBUTING.md).

<!-- ## FAQ -->
