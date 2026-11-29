from fastapi import status

from app.exceptions.base import AppBaseException


class InvalidPriceInputError(AppBaseException):
    def __init__(self, detail: str = "That link or search isn't valid."):
        super().__init__(detail=detail, status_code=status.HTTP_400_BAD_REQUEST)


class PriceProcessingError(AppBaseException):
    def __init__(self, detail: str = "We couldn't read that product. Try again."):
        super().__init__(detail=detail, status_code=status.HTTP_422_UNPROCESSABLE_CONTENT)


class PriceUpstreamError(AppBaseException):
    """The shop, the archive or the exchange-rate service didn't answer in time."""

    def __init__(self, detail: str = "The shop didn't answer. Try again in a moment."):
        super().__init__(detail=detail, status_code=status.HTTP_502_BAD_GATEWAY)
