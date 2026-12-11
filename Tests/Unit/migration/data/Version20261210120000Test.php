<?php

namespace Mollie\Payment\Tests\Unit\migration\data;

use Doctrine\DBAL\DriverManager;
use Doctrine\DBAL\Schema\Schema;
use Mollie\Payment\Migrations\Version20261210120000;
use OxidEsales\TestingLibrary\UnitTestCase;
use Psr\Log\NullLogger;

require_once __DIR__ . '/../../../../migration/data/Version20261210120000.php'; // migrations are loaded by path, not by the autoloader

class Version20261210120000Test extends UnitTestCase
{
    /**
     * Runs the migration on a separate in-memory DB, so the migration can't use the shop DB through the OXID framework
     *
     * @param  string|false $sConfig    CONFIG of mollieapplepay in molliepaymentconfig, false = no row
     * @param  bool $blApplePayExists     mollieapplepay exists in oxpayments (module was installed before)
     * @return array statements and their parameters
     */
    protected function runMigration($sConfig, $blApplePayExists = true)
    {
        $oConnection = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
        $oConnection->executeStatement('CREATE TABLE molliepaymentconfig (OXID VARCHAR(32) PRIMARY KEY, API VARCHAR(32), CONFIG TEXT NOT NULL)');
        $oConnection->executeStatement('CREATE TABLE oxpayments (OXID VARCHAR(32) PRIMARY KEY, OXACTIVE INT)');
        if ($blApplePayExists === true) {
            $oConnection->executeStatement("INSERT INTO oxpayments VALUES ('mollieapplepay', 0)");
        }
        if ($sConfig !== false) {
            $oConnection->executeStatement("INSERT INTO molliepaymentconfig VALUES ('mollieapplepay', 'payment', ?)", [$sConfig]);
        }

        $oMigration = new Version20261210120000($oConnection, new NullLogger());
        $oMigration->up(new Schema());

        $aStatements = [];
        foreach ($oMigration->getSql() as $oQuery) {
            $aStatements[] = [$oQuery->getStatement(), $oQuery->getParameters()];
        }
        return $aStatements;
    }

    public function testUpWithoutPaymentConfig()
    {
        $this->assertSame([
            ["INSERT INTO molliepaymentconfig (OXID, API, CONFIG) VALUES ('mollieapplepay', 'payment', ?)", ['{"express_button":"1"}']],
        ], $this->runMigration(false));
    }

    public function testUpKeepsPaymentConfig()
    {
        $aStatements = $this->runMigration('{"payment_description":"Order {orderId}"}');

        $this->assertCount(1, $aStatements);
        $this->assertSame("UPDATE molliepaymentconfig SET CONFIG = ? WHERE OXID = 'mollieapplepay'", $aStatements[0][0]);
        $this->assertSame(['payment_description' => 'Order {orderId}', 'express_button' => '1'], json_decode($aStatements[0][1][0], true));
    }

    public function testUpExpressButtonAlreadySet()
    {
        $this->assertSame([], $this->runMigration('{"express_button":"0"}'));
    }

    public function testUpNewInstallation()
    {
        $this->assertSame([], $this->runMigration(false, false));
    }
}
